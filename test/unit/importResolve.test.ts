import * as assert from 'assert';
import { fixture, mockFetch, RouteEntry } from '../helpers';
import { ResolvedHolding, resolveHoldings } from '../../src/import/resolve';
import { ParsedHolding } from '../../src/import/types';
import { HttpError, NotFoundError } from '../../src/market/http';
import { MarketDataService } from '../../src/market/marketData';
import { UnusableQuoteError } from '../../src/market/yahoo';
import { symbolKey } from '../../src/symbols';
import { Currency, Market, Quote, SymbolRef } from '../../src/types';

const holding = (symbol: string, market: Market, extra: Partial<ParsedHolding> = {}): ParsedHolding => ({ symbol, market, quantity: 1, buyPrice: 10, ...extra });

const quoteOf = (symbol: string, currency: Currency): Quote => ({ symbol, price: 10, prevClose: 10, change: 0, changePercent: 0, currency, source: 'yahoo', time: 0 });

interface World {
  /** Listings with a price: "NSE:RELIANCE". */
  listed?: string[];
  isins?: Record<string, SymbolRef>;
  /** Lookups ("NSE:RELIANCE" or an ISIN) that fail, and how. */
  failing?: Record<string, Error>;
  /** What the provider calls a listing. */
  names?: Record<string, string>;
}

function fakeDeps({ listed = [], isins = {}, failing = {}, names = {} }: World) {
  const asked: string[] = [];
  const answer = async <T>(key: string, value: () => T): Promise<T> => {
    asked.push(key);
    await Promise.resolve();
    if (failing[key]) throw failing[key];
    return value();
  };
  return {
    asked,
    quote: (ref: SymbolRef) =>
      answer(symbolKey(ref), () => {
        if (!listed.includes(symbolKey(ref))) throw new NotFoundError(`${ref.symbol}: no data found`);
        return { ...quoteOf(ref.symbol, ref.market === 'NSE' || ref.market === 'BSE' ? 'INR' : 'USD'), name: names[symbolKey(ref)] };
      }),
    findIsin: (isin: string) => answer(isin, () => isins[isin]),
  };
}

const brief = (r: ResolvedHolding): string => `${r.check} ${r.market}:${r.symbol}`;

/** Resolves one holding; gives the outcome, the problem and everything that was asked for, in order. */
async function resolveOne(h: ParsedHolding, world: World) {
  const deps = fakeDeps(world);
  const [r] = await resolveHoldings([h], deps);
  return { result: brief(r), problem: r.problem, asked: deps.asked };
}

/** Distinct made-up tickers, none ending in A or B. */
const tickers = (n: number): string[] => Array.from({ length: n }, (_, i) => `Q${String.fromCharCode(67 + Math.floor(i / 20))}${String.fromCharCode(67 + (i % 20))}`);

const OFFLINE = new Error('fetch failed');
const LIMITED = new HttpError(429, 'HTTP 429');

describe('Import: US symbols', () => {
  it('writes share classes the way this extension stores them', async () => {
    for (const symbol of ['BRK/B', 'BRK B', 'BRK-B', 'BRK.B', ' brk/b ', 'BRKB']) {
      const { result, asked } = await resolveOne(holding(symbol, 'US'), { listed: ['US:BRK.B'] });
      assert.strictEqual(result, 'found US:BRK.B', symbol);
      assert.deepStrictEqual(asked, ['US:BRK.B']);
    }
  });

  it('tries a dot before the last letter only when the symbol does not exist', async () => {
    const guessed = await resolveOne(holding('XYZB', 'US'), { listed: ['US:XYZ.B'] });
    assert.deepStrictEqual([guessed.result, guessed.asked], ['found US:XYZ.B', ['US:XYZB', 'US:XYZ.B']]);
    const real = await resolveOne(holding('CMCSA', 'US'), { listed: ['US:CMCSA', 'US:CMCS.A'] });
    assert.deepStrictEqual([real.result, real.asked], ['found US:CMCSA', ['US:CMCSA']]);
  });

  it('tries the dot for 3 to 5 letters ending in A or B only', async () => {
    for (const symbol of ['XYZC', 'XB', 'ZZZZ']) assert.deepStrictEqual((await resolveOne(holding(symbol, 'US'), {})).asked, [`US:${symbol}`]);
    assert.deepStrictEqual((await resolveOne(holding('WXYZA', 'US'), {})).asked, ['US:WXYZA', 'US:WXYZ.A']);
  });

  it('asks for a known joined share class in the only form that exists', async () => {
    const { result, asked } = await resolveOne(holding('BRKB', 'US'), { failing: { 'US:BRK.B': OFFLINE } });
    assert.deepStrictEqual([result, asked], ['unchecked US:BRK.B', ['US:BRK.B']], 'BRKB would never get a price');
  });

  it('takes only a single letter after a space for a share class: "JOHN LI" is a person', async () => {
    for (const cell of ['JOHN LI', 'ANNA WU', 'MARY  JO']) {
      const { result, asked } = await resolveOne(holding(cell, 'US'), {});
      assert.deepStrictEqual([result, asked], [`missing US:${cell}`, []]);
    }
    for (const [cell, symbol] of [['BF B', 'BF.B'], ['XYZ / WS', 'XYZ.WS'], ['XYZ-WS', 'XYZ.WS'], ['XYZ/A', 'XYZ.A']]) {
      assert.deepStrictEqual((await resolveOne(holding(cell, 'US'), { listed: [`US:${symbol}`] })).asked, [`US:${symbol}`], cell);
    }
  });

  it('reports an unknown symbol as missing, with a reason', async () => {
    const { result, problem } = await resolveOne(holding('ZZZZ', 'US'), {});
    assert.strictEqual(result, 'missing US:ZZZZ');
    assert.match(problem!, /No price found/);
  });

  it('keeps everything that does not look like a ticker on this computer', async () => {
    const cells = ['JANE DOE', 'ROTH IRA', 'Some Fund Name', '912797KX4', 'AAPL250620C240', 'BTC-USD', 'Z12345678', '12345678', 'ABCDEF', 'BRK.ABC', ''];
    for (const cell of cells) {
      const { result, asked, problem } = await resolveOne(holding(cell, 'US'), {});
      assert.strictEqual(result, `missing US:${cell.toUpperCase()}`, 'shown as the file has it');
      assert.deepStrictEqual(asked, [], cell);
      assert.match(problem!, /not a symbol/, cell);
    }
    for (const cell of ['Z12345678', '1234567890', 'ABCDE1234F', 'JANE DOE', 'A NAME', 'A.B', 'X'.repeat(16)]) {
      for (const market of ['NSE', 'BSE', 'CRYPTO'] as const) assert.deepStrictEqual((await resolveOne(holding(cell, market), {})).asked, [], `${market} ${cell}`);
    }
  });
});

describe('Import: personal numbers', () => {
  const MARKETS = ['US', 'NSE', 'BSE', 'CRYPTO'] as const;

  it('never asks for a tax number, whatever is around it or between its parts', async () => {
    const cells = ['ABCDE1234F', 'ABCDE1234F-EQ', 'abcde1234f-be', 'ABCDE1234F-EQ.NS', 'ABCDE1234F.BO', 'PAN-ABCDE1234F', 'PANABCDE1234F', 'PAN ABCDE1234F', 'ABCDE-1234F', 'ABCDE 1234 F', 'ABCDE1234F-USD', 'ABCDE1234FUSD', '(ABCDE1234F)', 'ABCDE1234F-HUF'];
    for (const cell of cells) {
      for (const market of MARKETS) {
        const { result, asked } = await resolveOne(holding(cell, market), {});
        assert.deepStrictEqual(asked, [], `${market} ${cell}`);
        assert.match(result, /^missing /, `${market} ${cell}`);
      }
    }
  });

  it('never asks for a Zerodha client ID on the Indian markets', async () => {
    for (const cell of ['AB1234', 'zb1234', 'AB-1234', 'AB 1234', 'AB1234-EQ', 'AB1234.NS', 'AB1234.BO']) {
      for (const market of ['NSE', 'BSE'] as const) {
        const { result, asked } = await resolveOne(holding(cell, market), {});
        assert.deepStrictEqual(asked, [], `${market} ${cell}`);
        assert.match(result, /^missing /, `${market} ${cell}`);
      }
    }
  });

  it('nor for a client ID in the crypto column, where Yahoo would be asked for it with -USD', async () => {
    for (const cell of ['AB1234', 'zb1234', 'AB-1234', 'AB 1234', 'AB1234-USD', 'AB1234/USD', 'AB1234USD', 'AB1234 USD']) {
      const { result, asked } = await resolveOne(holding(cell, 'CRYPTO'), {});
      assert.deepStrictEqual(asked, [], cell);
      assert.match(result, /^missing /, cell);
    }
  });

  it('still asks for real symbols that look a little like them', async () => {
    // EBBETF0430-EQ without its separator has five letters, four digits and a letter in it.
    for (const symbol of ['EBBETF0430', 'EBBETF0431', 'EBBETF0430-EQ', 'EBBETF0431.NS', 'SETF10GILT', 'M&M', 'BAJAJ-AUTO', '21STCENMGM', '3IINFOLTD']) {
      assert.ok((await resolveOne(holding(symbol, 'NSE'), {})).asked.length > 0, symbol);
    }
    for (const symbol of ['BTC', '1INCH', 'USD1']) assert.deepStrictEqual((await resolveOne(holding(symbol, 'CRYPTO'), {})).asked, [`CRYPTO:${symbol}`]);
  });
});

describe('Import: Indian symbols', () => {
  it('tries NSE, then BSE, for a row that says NSE', async () => {
    const both = await resolveOne(holding('RELIANCE', 'NSE'), { listed: ['NSE:RELIANCE', 'BSE:RELIANCE'] });
    assert.deepStrictEqual([both.result, both.asked], ['found NSE:RELIANCE', ['NSE:RELIANCE']]);
    const bse = await resolveOne(holding('SMALLCO-BE', 'NSE'), { listed: ['BSE:SMALLCO'] });
    assert.deepStrictEqual([bse.result, bse.asked], ['found BSE:SMALLCO', ['NSE:SMALLCO-BE', 'NSE:SMALLCO', 'BSE:SMALLCO']]);
  });

  it('never looks on NSE for a row that says BSE: the letters can be another company there', async () => {
    for (const h of [holding('ZEAL', 'BSE'), holding('ZEAL.BO', 'NSE')]) {
      assert.strictEqual((await resolveOne(h, { listed: ['NSE:ZEAL', 'BSE:ZEAL'] })).result, 'found BSE:ZEAL');
      const none = await resolveOne(h, { listed: ['NSE:ZEAL'] });
      assert.deepStrictEqual([none.result, none.asked], ['missing BSE:ZEAL', ['BSE:ZEAL']]);
    }
    assert.strictEqual((await resolveOne(holding('ZEAL.NS', 'BSE'), { listed: ['NSE:ZEAL', 'BSE:ZEAL'] })).result, 'found NSE:ZEAL');
  });

  it('drops a series suffix only when the full symbol does not exist', async () => {
    for (const s of ['EQ', 'BE', 'BZ', 'BL', 'BT', 'SM', 'ST', 'SZ', 'GB', 'IV', 'RR']) {
      const { result, asked } = await resolveOne(holding(`ABC-${s}`, 'NSE'), { listed: ['NSE:ABC'] });
      assert.deepStrictEqual([result, asked], ['found NSE:ABC', [`NSE:ABC-${s}`, 'NSE:ABC']]);
    }
    const sm = await resolveOne(holding('ABC-SM', 'NSE'), { listed: ['NSE:ABC', 'NSE:ABC-SM'] });
    assert.strictEqual(sm.result, 'found NSE:ABC-SM');
  });

  it('keeps symbols that contain "-" or "&"', async () => {
    for (const s of ['BAJAJ-AUTO', 'M&M']) {
      const { result, asked } = await resolveOne(holding(s, 'NSE'), { listed: [`NSE:${s}`] });
      assert.deepStrictEqual([result, asked], [`found NSE:${s}`, [`NSE:${s}`]]);
    }
    assert.ok(!(await resolveOne(holding('BAJAJ-AUTO', 'NSE'), {})).asked.includes('NSE:BAJAJ'));
  });

  it('does not give rights and partly paid shares the price of the ordinary share', async () => {
    for (const s of ['ABC-RE', 'ABC-E1', 'ABC-W1']) assert.strictEqual((await resolveOne(holding(s, 'NSE'), { listed: ['NSE:ABC'] })).result, `missing NSE:${s}`);
  });

  it('never asks for a BSE number; only the ISIN can help', async () => {
    const isins = { INE002A01018: { symbol: 'RELIANCE', market: 'NSE' } } as const;
    const found = await resolveOne(holding('500325', 'BSE', { isin: 'INE002A01018' }), { listed: ['NSE:RELIANCE'], isins });
    assert.deepStrictEqual([found.result, found.asked], ['found NSE:RELIANCE', ['INE002A01018', 'NSE:RELIANCE']]);
    const alone = await resolveOne(holding('500325', 'BSE'), {});
    assert.deepStrictEqual([alone.result, alone.asked], ['missing BSE:500325', []]);
    assert.match(alone.problem!, /BSE number/);
  });

  it('says that sovereign gold bonds have no prices, without asking', async () => {
    const { result, problem, asked } = await resolveOne(holding('SGBFEB32IV-GB', 'NSE', { isin: 'IN0020230184' }), {});
    assert.deepStrictEqual([result, asked], ['missing NSE:SGBFEB32IV-GB', []]);
    assert.match(problem!, /gold bonds/);
  });

  it('says when nothing has the ISIN', async () => {
    const { result, problem } = await resolveOne(holding('', 'NSE', { isin: 'INE002A01018' }), {});
    assert.strictEqual(result, 'missing NSE:');
    assert.match(problem!, /ISIN/);
  });
});

describe('Import: ISIN first', () => {
  const ZEAL = { INE819S01025: { symbol: 'ZEAL', market: 'BSE' } } as const;

  it('takes exactly the listing the ISIN gives, without looking at the same letters on NSE', async () => {
    for (const symbol of ['', 'ZEAL', '539963']) {
      const { result, asked } = await resolveOne(holding(symbol, 'NSE', { isin: ' ine819s01025 ' }), { listed: ['NSE:ZEAL', 'BSE:ZEAL'], isins: ZEAL });
      assert.deepStrictEqual([result, asked], ['found BSE:ZEAL', ['INE819S01025', 'BSE:ZEAL']], symbol);
    }
  });

  it('believes the ISIN over the symbol, which may have been given to another company', async () => {
    const isins = { US30303M1027: { symbol: 'META', market: 'US' } } as const;
    const { result, asked } = await resolveOne(holding('FB', 'US', { isin: 'US30303M1027' }), { listed: ['US:FB', 'US:META'], isins });
    assert.deepStrictEqual([result, asked], ['found US:META', ['US30303M1027', 'US:META']]);
  });

  it('uses the symbol when the ISIN is not known', async () => {
    const { result, asked } = await resolveOne(holding('SMALLCO', 'NSE', { isin: 'INE002A01018' }), { listed: ['BSE:SMALLCO'] });
    assert.deepStrictEqual([result, asked], ['found BSE:SMALLCO', ['INE002A01018', 'NSE:SMALLCO', 'BSE:SMALLCO']]);
    const us = await resolveOne(holding('XYZB', 'US', { isin: 'US0378331005' }), { listed: ['US:XYZ.B'] });
    assert.deepStrictEqual(us.asked, ['US0378331005', 'US:XYZB', 'US:XYZ.B']);
  });

  it('is missing when the listing of the ISIN has no price, whatever else has the same letters', async () => {
    const { result, asked } = await resolveOne(holding('ZEAL', 'NSE', { isin: 'INE819S01025' }), { listed: ['NSE:ZEAL'], isins: ZEAL });
    assert.deepStrictEqual([result, asked], ['missing NSE:ZEAL', ['INE819S01025', 'BSE:ZEAL']]);
  });

  it('never offers the symbol when the ISIN lookup failed: it could be another company', async () => {
    const failing = { INE819S01025: OFFLINE, US0846707026: LIMITED };
    for (const [h, expected] of [
      [holding('ZEAL-BE', 'NSE', { isin: 'INE819S01025' }), 'missing NSE:ZEAL-BE'],
      [holding('ZEAL', 'BSE', { isin: 'INE819S01025' }), 'missing BSE:ZEAL'],
      [holding('', 'NSE', { isin: 'INE819S01025' }), 'missing NSE:'],
      [holding('BRK/B', 'US', { isin: 'US0846707026' }), 'missing US:BRK.B'],
    ] as const) {
      const deps = fakeDeps({ listed: ['NSE:ZEAL', 'BSE:ZEAL', 'US:BRK.B'], failing });
      const [r] = await resolveHoldings([h], deps);
      assert.deepStrictEqual([brief(r), r.retry, deps.asked.length], [expected, true, 1]);
      assert.match(r.problem!, /lookup failed.*Try again/);
    }
  });

  it('counts "not found" from the search itself as a failed lookup, not as an unknown ISIN', async () => {
    for (const error of [new HttpError(404, 'HTTP 404'), new NotFoundError('no data found')]) {
      const deps = fakeDeps({ listed: ['NSE:ZEAL'], failing: { INE819S01025: error } });
      const [r] = await resolveHoldings([holding('ZEAL', 'NSE', { isin: 'INE819S01025' })], deps);
      assert.deepStrictEqual([brief(r), r.retry, deps.asked], ['missing NSE:ZEAL', true, ['INE819S01025']]);
      assert.match(r.problem!, /lookup failed.*Try again/);
    }
  });

  it('says which rows are worth checking again', async () => {
    const [found, missing, unchecked] = await resolveHoldings([holding('MSFT', 'US'), holding('NOPE', 'US'), holding('SLOW', 'US')], fakeDeps({ listed: ['US:MSFT'], failing: { 'US:SLOW': OFFLINE } }));
    assert.deepStrictEqual([brief(unchecked), unchecked.retry], ['unchecked US:SLOW', true]);
    assert.ok(!('retry' in found) && !('retry' in missing));
  });

  it('does not turn a US holding into an Indian one', async () => {
    const { result, problem, asked } = await resolveOne(holding('OLD', 'US', { isin: 'INE819S01025' }), { listed: ['BSE:ZEAL', 'US:OLD'], isins: ZEAL });
    assert.deepStrictEqual([result, asked], ['missing US:OLD', ['INE819S01025']]);
    assert.match(problem!, /currency/);
  });

  it('has no meaning for coins', async () => {
    assert.deepStrictEqual((await resolveOne(holding('BTC', 'CRYPTO', { isin: 'US0378331005' }), { listed: ['CRYPTO:BTC'] })).asked, ['CRYPTO:BTC']);
  });
});

describe('Import: mutual funds', () => {
  const FUND = holding('', 'NSE', { isin: 'INF879O01027', name: 'Invented Flexi Cap Fund' });
  const REASON = 'No price found for this ISIN. Mutual funds cannot be tracked, and an ETF needs its symbol.';

  it('leaves out a row whose ISIN search only finds a fund code', async () => {
    const fetch = mockFetch([['/v1/finance/search', { body: { quotes: [{ symbol: '0P0000YWL1.BO', quoteType: 'MUTUALFUND' }] } }]]);
    const market = new MarketDataService({ fetch, getFinnhubKey: () => undefined });
    const [r] = await resolveHoldings([FUND], { quote: (ref) => market.checkQuote(ref), findIsin: (isin) => market.findIsin(isin) });
    assert.deepStrictEqual([brief(r), r.problem, r.retry, fetch.calls.length], ['missing NSE:', REASON, undefined, 1]);
  });

  it('still finds an exchange-traded fund by its symbol when the search does not know its ISIN', async () => {
    const { result, asked } = await resolveOne(holding('GOLDBEES', 'NSE', { isin: 'INF204KB17I5' }), { listed: ['NSE:GOLDBEES'] });
    assert.deepStrictEqual([result, asked], ['found NSE:GOLDBEES', ['INF204KB17I5', 'NSE:GOLDBEES']]);
  });

  it('speaks of funds for a fund ISIN only', async () => {
    assert.strictEqual((await resolveOne(FUND, {})).problem, REASON);
    assert.strictEqual((await resolveOne(holding('', 'NSE', { isin: 'INE002A01018' }), {})).problem, 'No price found for this ISIN.');
  });
});

describe('Import: names', () => {
  const world: World = { listed: ['BSE:ZEAL', 'US:FB', 'NSE:NIFTYBEES'], names: { 'BSE:ZEAL': 'Zeal Aqua Limited', 'US:FB': 'ProShares S&P 500 Dynamic Buffer ETF', 'NSE:NIFTYBEES': 'Nippon India ETF Nifty 50 BeES' } };
  const named = async (h: ParsedHolding) => (await resolveHoldings([h], fakeDeps(world)))[0];

  it('gives the name of the listing and marks one that does not fit', async () => {
    const fits = await named(holding('ZEAL', 'BSE', { name: 'ZEAL AQUA LTD' }));
    assert.deepStrictEqual([fits.foundName, 'nameDiffers' in fits], ['Zeal Aqua Limited', false]);
    const other = await named(holding('ZEAL', 'BSE', { name: 'Zeal Global Services Ltd' }));
    assert.deepStrictEqual([other.check, other.foundName, other.nameDiffers, other.name], ['found', 'Zeal Aqua Limited', true, 'Zeal Global Services Ltd']);
    assert.strictEqual((await named(holding('FB', 'US', { name: 'META PLATFORMS INC CLASS A' }))).nameDiffers, true);
  });

  it('is judged per row, also when rows share a lookup', async () => {
    const rows = await resolveHoldings([holding('ZEAL', 'BSE', { name: 'Zeal Aqua' }), holding('ZEAL', 'BSE', { name: 'Focus Lighting' }), holding('ZEAL', 'BSE')], fakeDeps(world));
    assert.deepStrictEqual(rows.map((r) => r.nameDiffers), [undefined, true, undefined]);
  });

  it('marks nothing when either name is unknown or the file only repeats the symbol', async () => {
    assert.ok(!('nameDiffers' in (await named(holding('ZEAL', 'BSE')))));
    assert.ok(!('nameDiffers' in (await named(holding('NIFTYBEES', 'NSE', { name: 'NIFTYBEES' })))));
    const [r] = await resolveHoldings([holding('ZEAL', 'BSE', { name: 'Focus Lighting' })], fakeDeps({ listed: ['BSE:ZEAL'] }));
    assert.ok(!('nameDiffers' in r) && !('foundName' in r));
  });
});

describe('Import: old prices', () => {
  const NOW = Date.UTC(2026, 11, 30, 12);
  const DAY = 86_400_000;
  const priced = async (market: Market, time: number): Promise<ResolvedHolding> => {
    const quote = async (ref: SymbolRef) => ({ ...quoteOf(ref.symbol, market === 'NSE' || market === 'BSE' ? 'INR' : 'USD'), time });
    return (await resolveHoldings([holding('ABC', market)], { quote, findIsin: async () => undefined }, { now: () => NOW }))[0];
  };

  it('gives the day of a price that is more than 14 days old, and still finds the holding', async () => {
    const r = await priced('NSE', Date.UTC(2024, 6, 23, 10));
    assert.deepStrictEqual([r.check, r.priceDay, 'problem' in r], ['found', '2024-07-23', false]);
    assert.strictEqual((await priced('US', NOW - 14 * DAY - 1)).priceDay, '2026-12-16');
  });

  it('says nothing after a long holiday, or when the time of the price is not known', async () => {
    for (const time of [NOW, NOW - 10 * DAY, NOW - 14 * DAY, 0, NaN]) assert.ok(!('priceDay' in (await priced('US', time))), String(time));
  });

  it("counts days in the market's own time zone", async () => {
    const evening = Date.UTC(2026, 0, 5, 20); // 01:30 on the 6th in India, 15:00 on the 5th in New York
    const night = Date.UTC(2026, 0, 6, 3); // 22:00 on the 5th in New York
    assert.deepStrictEqual([(await priced('NSE', evening)).priceDay, (await priced('BSE', evening)).priceDay], ['2026-01-06', '2026-01-06']);
    assert.deepStrictEqual([(await priced('US', evening)).priceDay, (await priced('US', night)).priceDay], ['2026-01-05', '2026-01-05']);
    assert.strictEqual((await priced('CRYPTO', night)).priceDay, '2026-01-06');
  });

  it('is not given for a Yahoo quote that comes without a time', async () => {
    const answer = (regularMarketTime?: number) => mockFetch([['/chart/', { body: { chart: { result: [{ meta: { regularMarketPrice: 2, currency: 'USD', regularMarketTime } }] } } }]]);
    const dayOf = async (time?: number) => {
      const market = new MarketDataService({ fetch: answer(time), getFinnhubKey: () => undefined });
      return (await resolveHoldings([holding('ABC', 'US')], { quote: (ref) => market.checkQuote(ref), findIsin: async () => undefined }))[0].priceDay;
    };
    assert.strictEqual(await dayOf(), undefined);
    assert.strictEqual(await dayOf(Date.UTC(2024, 6, 23, 20) / 1000), '2024-07-23');
  });
});

describe('Import: crypto symbols', () => {
  it('reads the pair with USD as the coin', async () => {
    for (const s of ['BTC', 'BTC-USD', 'BTC/USD', 'BTCUSD', 'btc-usd']) {
      const { result, asked } = await resolveOne(holding(s, 'CRYPTO'), { listed: ['CRYPTO:BTC'] });
      assert.deepStrictEqual([result, asked], ['found CRYPTO:BTC', ['CRYPTO:BTC']], s);
    }
    assert.strictEqual((await resolveOne(holding('DOGE-USD', 'CRYPTO'), { listed: ['CRYPTO:DOGE'] })).result, 'found CRYPTO:DOGE');
  });

  it('never shortens a coin whose own name ends in USD', async () => {
    for (const [coin, other] of [['TUSD', 'T'], ['PYUSD', 'PY'], ['CRVUSD', 'CRV'], ['FRAXUSD', 'FRAX'], ['EURUSD', 'EUR']]) {
      const { result, asked } = await resolveOne(holding(coin, 'CRYPTO'), { listed: [`CRYPTO:${other}`] });
      assert.deepStrictEqual([result, asked], [`missing CRYPTO:${coin}`, [`CRYPTO:${coin}`]]);
    }
  });
});

describe('Import: failed lookups', () => {
  it('leaves a usable symbol unchecked', async () => {
    const us = await resolveOne(holding('BRK/B', 'US'), { failing: { 'US:BRK.B': OFFLINE } });
    assert.strictEqual(us.result, 'unchecked US:BRK.B');
    assert.match(us.problem!, /still import/);
    assert.strictEqual((await resolveOne(holding('CMCSA', 'US'), { failing: { 'US:CMCSA': OFFLINE } })).result, 'unchecked US:CMCSA');
  });

  it('stores an unchecked Indian symbol without its series, on the exchange the file names', async () => {
    assert.strictEqual((await resolveOne(holding('ABC-BE', 'NSE'), { failing: { 'NSE:ABC-BE': OFFLINE } })).result, 'unchecked NSE:ABC');
    const rows = await resolveHoldings([holding('ABC', 'NSE'), holding('ABC', 'BSE')], fakeDeps({ failing: { 'NSE:ABC': OFFLINE, 'BSE:ABC': OFFLINE } }));
    assert.deepStrictEqual(rows.map(brief), ['unchecked NSE:ABC', 'unchecked BSE:ABC']);
  });

  it('never stores a guess unchecked', async () => {
    for (const [h, fails, expected] of [
      [holding('XYZ', 'NSE'), 'BSE:XYZ', 'missing NSE:XYZ'],
      [holding('XYZ-BE', 'NSE'), 'BSE:XYZ', 'missing NSE:XYZ-BE'],
      [holding('ZZZAB', 'US'), 'US:ZZZA.B', 'missing US:ZZZAB'],
    ] as const) {
      const [r] = await resolveHoldings([h], fakeDeps({ failing: { [fails]: OFFLINE } }));
      assert.deepStrictEqual([brief(r), r.retry], [expected, true], fails);
      assert.match(r.problem!, /lookup failed.*Try again/);
    }
  });

  it('leaves the symbol without its series unchecked when that lookup fails: it is still the same share', async () => {
    const { result } = await resolveOne(holding('TATASTEEL-BE', 'NSE'), { failing: { 'NSE:TATASTEEL': OFFLINE } });
    assert.strictEqual(result, 'unchecked NSE:TATASTEEL');
  });

  it('asks to try again when only an ISIN could have helped', async () => {
    for (const symbol of ['', '500325']) {
      const { result, problem } = await resolveOne(holding(symbol, 'BSE', { isin: 'INE002A01018' }), { failing: { INE002A01018: OFFLINE } });
      assert.strictEqual(result, `missing BSE:${symbol}`);
      assert.match(problem!, /lookup failed.*Try again/);
    }
  });

  it('keeps the listing the ISIN gave when its price cannot be checked', async () => {
    const isins = { INE155A01022: { symbol: 'TMPV', market: 'BSE' } } as const;
    assert.strictEqual((await resolveOne(holding('TATAMOTORS', 'NSE', { isin: 'INE155A01022' }), { isins, failing: { 'BSE:TMPV': OFFLINE } })).result, 'unchecked BSE:TMPV');
  });

  it('tells "no usable price" from "refused to answer"', async () => {
    assert.strictEqual((await resolveOne(holding('AAA', 'US'), { failing: { 'US:AAA': new UnusableQuoteError('no price') } })).result, 'missing US:AAA');
    assert.strictEqual((await resolveOne(holding('AAA', 'US'), { failing: { 'US:AAA': new HttpError(404, 'HTTP 404') } })).result, 'missing US:AAA');
    assert.strictEqual((await resolveOne(holding('AAA', 'US'), { failing: { 'US:AAA': new HttpError(403, 'HTTP 403') } })).result, 'unchecked US:AAA');
  });

  for (const [name, error, most] of [
    ['rate limited', LIMITED, 6],
    ['offline', OFFLINE, 11],
  ] as const) {
    it(`stops asking when ${name}`, async () => {
      const symbols = tickers(100);
      const deps = fakeDeps({ failing: Object.fromEntries(symbols.map((s) => [`US:${s}`, error])) });
      const rows = await resolveHoldings([...symbols.map((s) => holding(s, 'US')), holding('', 'NSE', { isin: 'INE002A01018' })], deps);
      assert.ok(deps.asked.length <= most, `${deps.asked.length} requests`);
      assert.ok(rows.slice(0, 100).every((r) => r.check === 'unchecked'));
      assert.strictEqual(rows[100].check, 'missing');
      assert.match(rows[100].problem!, /Try again/);
    });
  }

  for (const [name, error, bearable] of [
    ['2 rate limits', LIMITED, 2],
    ['7 other failures', OFFLINE, 7],
  ] as const) {
    it(`carries on after ${name} in a row`, async () => {
      const symbols = tickers(40);
      const deps = fakeDeps({ listed: symbols.map((s) => `US:${s}`), failing: Object.fromEntries(symbols.slice(0, bearable).map((s) => [`US:${s}`, error])) });
      const rows = await resolveHoldings(symbols.map((s) => holding(s, 'US')), deps);
      assert.strictEqual(rows.filter((r) => r.check === 'found').length, 40 - bearable);
    });
  }

  it('counts "no such symbol" as an answer', async () => {
    // Two rate limits, then an unknown symbol, over and over: never three failures in a row.
    const symbols = tickers(60);
    const deps = fakeDeps({ failing: Object.fromEntries(symbols.filter((_, i) => i % 3 !== 2).map((s) => [`US:${s}`, LIMITED])) });
    await resolveHoldings(symbols.map((s) => holding(s, 'US')), deps);
    assert.strictEqual(deps.asked.length, 60);
  });

  it('carries on after failures that are not in a row', async () => {
    const symbols = tickers(60);
    const bad = symbols.filter((_, i) => i % 6 === 0);
    const deps = fakeDeps({ listed: symbols.map((s) => `US:${s}`), failing: Object.fromEntries(bad.map((s) => [`US:${s}`, LIMITED])) });
    const rows = await resolveHoldings(symbols.map((s) => holding(s, 'US')), deps);
    assert.strictEqual(deps.asked.length, 60);
    assert.strictEqual(rows.filter((r) => r.check === 'unchecked').length, bad.length);
  });
});

describe('Import: price currency', () => {
  it('does not accept a price in another currency than the market has', async () => {
    const asked: string[] = [];
    const deps = {
      quote: async (ref: SymbolRef): Promise<Quote> => {
        asked.push(symbolKey(ref));
        return quoteOf(ref.symbol, ref.market === 'NSE' ? 'USD' : 'INR');
      },
      findIsin: async () => undefined,
    };
    const [india, us] = await resolveHoldings([holding('ODD', 'NSE'), holding('ODD', 'US')], deps);
    assert.strictEqual(brief(india), 'found BSE:ODD', 'the next listing is tried');
    assert.strictEqual(brief(us), 'missing US:ODD');
    assert.match(us.problem!, /currency/);
  });
});

describe('Import: many rows', () => {
  it('keeps the order and every other field, and does not change the input', async () => {
    const rows = [
      holding('MSFT', 'US', { account: 'ROTH IRA', name: 'Microsoft', quantity: 3, buyDate: '2024-01-02' }),
      holding('NOPE', 'US'),
      holding('BRK/B', 'US', { account: 'Individual' }),
    ];
    const before = JSON.parse(JSON.stringify(rows));
    const out = await resolveHoldings(rows, fakeDeps({ listed: ['US:MSFT', 'US:BRK.B'] }));
    assert.deepStrictEqual(rows, before);
    assert.deepStrictEqual(out[0], { ...rows[0], check: 'found' });
    assert.deepStrictEqual(out.map(brief), ['found US:MSFT', 'missing US:NOPE', 'found US:BRK.B']);
    assert.strictEqual(out[2].account, 'Individual');
  });

  it('asks once per symbol, however it is written, and reports progress per symbol', async () => {
    const deps = fakeDeps({ listed: ['US:BRK.B', 'NSE:TCS'] });
    const progress: Array<[number, number]> = [];
    const rows = [holding('BRK/B', 'US'), holding('BRK.B', 'US'), holding('TCS', 'NSE'), holding('TCS', 'NSE', { isin: 'INE467B01029' })];
    const out = await resolveHoldings(rows, deps, { onProgress: (done, total) => progress.push([done, total]) });
    assert.ok(out.every((r) => r.check === 'found'));
    assert.deepStrictEqual(deps.asked.sort(), ['INE467B01029', 'NSE:TCS', 'US:BRK.B']);
    assert.deepStrictEqual(progress, [[0, 3], [1, 3], [2, 3], [3, 3]]);
  });

  it('runs a few lookups at a time', async () => {
    let running = 0;
    let most = 0;
    const quote = async (ref: SymbolRef) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setImmediate(r));
      running--;
      return quoteOf(ref.symbol, 'USD');
    };
    await resolveHoldings(tickers(30).map((s) => holding(s, 'US')), { quote, findIsin: async () => undefined });
    assert.strictEqual(most, 4);
  });

  it('passes on an error of the progress display', async () => {
    const onProgress = (done: number) => {
      if (done > 0) throw new Error('panel gone');
    };
    await assert.rejects(resolveHoldings([holding('MSFT', 'US')], fakeDeps({ listed: ['US:MSFT'] }), { onProgress }), /panel gone/);
  });

  it('handles an empty file', async () => {
    assert.deepStrictEqual(await resolveHoldings([], fakeDeps({})), []);
  });
});

describe('Import: cancelling', () => {
  const isAbort = (e: unknown) => e instanceof Error && e.name === 'AbortError';

  it('rejects at once, without waiting for running lookups, and asks for nothing more', async () => {
    const abort = new AbortController();
    const release: Array<() => void> = [];
    let progressAfter = 0;
    const quote = (ref: SymbolRef) => new Promise<Quote>((resolve) => release.push(() => resolve(quoteOf(ref.symbol, 'USD'))));
    const run = resolveHoldings(
      tickers(20).map((s) => holding(s, 'US')),
      { quote, findIsin: async () => undefined },
      { signal: abort.signal, onProgress: () => abort.signal.aborted && progressAfter++ },
    );
    assert.strictEqual(release.length, 4);
    abort.abort();
    await assert.rejects(run, isAbort);
    release.forEach((r) => r());
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(release.length, 4);
    assert.strictEqual(progressAfter, 0);
  });

  it('leaves no listener behind on the signal', async () => {
    const { signal } = new AbortController();
    let listeners = 0;
    const { addEventListener, removeEventListener } = signal;
    signal.addEventListener = (...a: Parameters<typeof addEventListener>) => (listeners++, addEventListener.apply(signal, a));
    signal.removeEventListener = (...a: Parameters<typeof removeEventListener>) => (listeners--, removeEventListener.apply(signal, a));
    await resolveHoldings([holding('MSFT', 'US')], fakeDeps({ listed: ['US:MSFT'] }), { signal });
    assert.strictEqual(listeners, 0);
  });

  it('does not start when already cancelled', async () => {
    const deps = fakeDeps({});
    await assert.rejects(resolveHoldings([holding('A', 'US')], deps, { signal: AbortSignal.abort() }), isAbort);
    assert.deepStrictEqual(deps.asked, []);
  });
});

describe('Import: with the real market data service', () => {
  // Yahoo sends its "Not Found" answer with HTTP status 404.
  const NOT_FOUND = { status: 404, body: fixture('yahoo/notfound.json') };
  const UNKNOWN_TO_FINNHUB: RouteEntry = ['finnhub.io', { body: fixture('finnhub/quote.unknown.json') }];

  async function resolveWith(h: ParsedHolding[], routes: RouteEntry[], key?: string) {
    const f = mockFetch(routes);
    const market = new MarketDataService({ fetch: f, getFinnhubKey: () => key });
    const rows = await resolveHoldings(h, { quote: (ref) => market.checkQuote(ref), findIsin: (isin) => market.findIsin(isin) });
    return { rows: rows.map(brief), full: rows, calls: f.calls, market };
  }

  for (const key of [undefined, 'k']) {
    it(`finds a mutual fund, and not an unknown symbol, ${key ? 'with' : 'without'} a Finnhub key`, async () => {
      const { rows, full, calls, market } = await resolveWith(
        [holding('FXAIX', 'US'), holding('ZZZQX', 'US')],
        [UNKNOWN_TO_FINNHUB, ['/chart/FXAIX?', { body: fixture('yahoo/FXAIX.1d.json') }], ['/chart/', NOT_FOUND]],
        key,
      );
      assert.deepStrictEqual(rows, ['found US:FXAIX', 'missing US:ZZZQX']);
      assert.strictEqual(calls.filter((c) => c.includes('finnhub.io')).length, key ? 1 : 0, 'only for what Yahoo does not know');
      assert.strictEqual(full[0].foundName, 'Fidelity 500 Index');
      assert.strictEqual(market.getFinnhubIssue(), undefined);
    });
  }

  it('uses Finnhub when Yahoo cannot be reached', async () => {
    const { rows } = await resolveWith([holding('AAPL', 'US')], [['finnhub.io', { body: fixture('finnhub/quote.AAPL.json') }], ['/chart/', { status: 500 }]], 'k');
    assert.deepStrictEqual(rows, ['found US:AAPL']);
  });

  it('finds a stock by its ISIN', async () => {
    const { rows } = await resolveWith(
      [holding('', 'NSE', { isin: 'INE002A01018' })],
      [['q=INE002A01018', { body: fixture('yahoo/search.INE002A01018.json') }], ['/chart/RELIANCE.NS?', { body: fixture('yahoo/RELIANCE.NS.1d.json') }]],
    );
    assert.deepStrictEqual(rows, ['found NSE:RELIANCE']);
  });

  it('leaves a symbol unchecked when Yahoo does not know it and Finnhub does not answer', async () => {
    const { full } = await resolveWith([holding('ZZZQX', 'US')], [['finnhub.io', { status: 429 }], ['/chart/', NOT_FOUND]], 'k');
    assert.deepStrictEqual([brief(full[0]), full[0].retry], ['unchecked US:ZZZQX', true]);
  });

  it('sends only symbols and ISINs', async () => {
    const h = holding('ZZZQX', 'US', { isin: 'US0378331005', name: 'Secretname Inc', account: 'Secretaccount', quantity: 987654, buyPrice: 123.456, buyDate: '2021-02-03' });
    const { calls } = await resolveWith([h], [['/search', { body: fixture('yahoo/search.none.json') }], ['/chart/', NOT_FOUND]]);
    assert.strictEqual(calls.length, 2);
    for (const c of calls) assert.ok(!/secret|987654|123\.456|2021/i.test(c), c);
  });

  it('after an HTTP 429 only the requests already running reach Yahoo', async () => {
    const { rows, calls } = await resolveWith(tickers(50).map((s) => holding(s, 'US')), [['/chart/', { status: 429 }]]);
    assert.ok(calls.length <= 4, `${calls.length} requests`);
    assert.ok(rows.every((r) => r.startsWith('unchecked')));
  });
});
