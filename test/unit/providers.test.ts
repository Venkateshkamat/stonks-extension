import * as assert from 'assert';
import { fixture, mockFetch } from '../helpers';
import { parseFinnhubQuote, FinnhubProvider } from '../../src/market/finnhub';
import { isValidIsin, parseYahooHistory, parseYahooIsinSearch, parseYahooQuote, UnusableQuoteError, YahooProvider, YAHOO_USER_AGENT } from '../../src/market/yahoo';
import { HttpError, NotFoundError, getJson } from '../../src/market/http';

describe('Yahoo parsing', () => {
  it('uses chartPreviousClose (range=1d) for equities: AAPL', () => {
    const q = parseYahooQuote(fixture('yahoo/AAPL.1d.json'), 'AAPL', false);
    assert.strictEqual(q.price, 347.725);
    assert.strictEqual(q.prevClose, 348.22);
    assert.ok(Math.abs(q.change - -0.495) < 1e-9);
    assert.ok(Math.abs(q.changePercent - -0.142) < 0.001); // matches Yahoo's regularMarketChangePercent
    assert.strictEqual(q.currency, 'USD');
    assert.strictEqual(q.source, 'yahoo');
    assert.strictEqual(q.time, 1792785601 * 1000);
  });

  it('parses an NSE quote in INR', () => {
    const q = parseYahooQuote(fixture('yahoo/RELIANCE.NS.1d.json'), 'RELIANCE.NS', false);
    assert.strictEqual(q.currency, 'INR');
    assert.strictEqual(q.prevClose, 1184.5);
    assert.ok(Math.abs(q.changePercent - 0.464) < 0.001);
  });

  it('derives crypto previous price from the rolling 24h change, not chartPreviousClose', () => {
    const q = parseYahooQuote(fixture('yahoo/BTC-USD.1d.json'), 'BTC-USD', true);
    // chartPreviousClose is 80039.69 (UTC midnight) but Yahoo's 24h change is -1.635%
    assert.ok(Math.abs(q.changePercent - -1.635) < 0.001);
    assert.ok(Math.abs(q.prevClose - 80803) < 1);
  });

  it('parses an index and FX (zero change)', () => {
    const idx = parseYahooQuote(fixture('yahoo/GSPC.1d.json'), '^GSPC', false);
    assert.strictEqual(idx.prevClose, 7663.43);
    assert.ok(idx.changePercent < 0);
    const fx = parseYahooQuote(fixture('yahoo/USDINR.1d.json'), 'USDINR=X', false);
    assert.strictEqual(fx.price, 94.93);
    assert.strictEqual(fx.currency, 'INR');
  });

  it('throws NotFoundError for unknown symbols', () => {
    assert.throws(() => parseYahooQuote(fixture('yahoo/notfound.json'), 'ZZZZ.NS', false), NotFoundError);
  });

  it('rejects responses without a price', () => {
    assert.throws(() => parseYahooQuote({ chart: { result: [{ meta: {} }] } }, 'X', false), /no price/);
  });

  it('rejects a price in a currency it would otherwise label as USD', () => {
    const inCurrency = (currency?: string) => ({ chart: { result: [{ meta: { regularMarketPrice: 100, chartPreviousClose: 99, currency } }] } });
    assert.throws(() => parseYahooQuote(inCurrency('EUR'), 'BTC-EUR', false), (e: unknown) => e instanceof UnusableQuoteError && /priced in EUR/.test(e.message));
    assert.strictEqual(parseYahooQuote(inCurrency('USD'), 'X', false).currency, 'USD');
    assert.strictEqual(parseYahooQuote(inCurrency(undefined), 'X', false).currency, 'USD');
  });

  it('parses history in exchange-local dates, skipping null closes', () => {
    const btc = parseYahooHistory(fixture('yahoo/BTC-USD.1mo.json'), 'BTC-USD');
    const dates = btc.map((d) => d.date);
    assert.ok(!dates.includes('2026-10-25'), 'null close for 2026-10-25 is skipped');
    assert.ok(dates.includes('2026-10-24') && dates.includes('2026-10-26'));
    assert.deepStrictEqual([...dates].sort(), dates);

    const aapl = parseYahooHistory(fixture('yahoo/AAPL.1mo.json'), 'AAPL');
    assert.strictEqual(aapl.length, 22);
    assert.strictEqual(aapl[aapl.length - 1].date, '2026-10-23'); // 13:30Z, EDT offset -4h
    assert.ok(Math.abs(aapl[aapl.length - 1].close - 347.73) < 0.01);

    const rel = parseYahooHistory(fixture('yahoo/RELIANCE.NS.1mo.json'), 'RELIANCE.NS');
    assert.strictEqual(rel[rel.length - 1].date, '2026-10-23'); // 03:45Z + IST offset
  });
});

describe('Yahoo provider requests', () => {
  it('requests range=1d with browser-like UA and encodes the symbol', async () => {
    const f = mockFetch([['/v8/finance/chart/', { body: fixture('yahoo/RELIANCE.NS.1d.json') }]]);
    const q = await new YahooProvider(f).getQuote('RELIANCE', 'NSE');
    assert.strictEqual(q.price, 1190);
    assert.ok(f.calls[0].includes('/RELIANCE.NS?range=1d&interval=1d'));
    assert.strictEqual(f.headers[0]['User-Agent'], YAHOO_USER_AGENT);
    await new YahooProvider(f).getQuoteRaw('^NSEI');
    assert.ok(f.calls[1].includes('%5ENSEI?range=1d'));
  });

  it('gives the name that comes with a quote, and a plain quote without one', async () => {
    const answer = (meta: object) => mockFetch([['/chart/', { body: { chart: { result: [{ meta: { regularMarketPrice: 2, chartPreviousClose: 1, currency: 'USD', ...meta } }] } } }]]);
    const nameOf = async (meta: object, market: 'US' | 'CRYPTO' = 'US') => (await new YahooProvider(answer(meta)).getNamedQuote('ABC', market)).name;
    assert.strictEqual(await nameOf({ longName: 'Abc Corporation', shortName: 'ABC CORP' }), 'Abc Corporation');
    assert.strictEqual(await nameOf({ longName: ' ', shortName: 'ABC CORP' }), 'ABC CORP');
    assert.strictEqual(await nameOf({ longName: 5 }), undefined);
    assert.strictEqual(await nameOf({ longName: 'Bitcoin USD' }, 'CRYPTO'), 'Bitcoin');
    assert.ok(!('name' in (await new YahooProvider(answer({ longName: 'Abc' })).getQuote('ABC', 'US'))), 'quotes that are cached and stored have no name');
  });

  it('requests range=1mo for history', async () => {
    const f = mockFetch([['/v8/finance/chart/', { body: fixture('yahoo/AAPL.1mo.json') }]]);
    const h = await new YahooProvider(f).getHistory('AAPL', 'US');
    assert.ok(f.calls[0].includes('range=1mo&interval=1d'));
    assert.strictEqual(h.length, 22);
  });

  it('asks for the same Yahoo coin in quotes, history and the 1D chart', async () => {
    const f = mockFetch([['/chart/', { body: fixture('yahoo/BTC-USD.1d.json') }]]);
    const yahoo = new YahooProvider(f);
    await Promise.all([yahoo.getQuote('ARB', 'CRYPTO'), yahoo.getNamedQuote('ARB', 'CRYPTO'), yahoo.getHistory('ARB', 'CRYPTO'), yahoo.getIntraday('ARB', 'CRYPTO')]);
    assert.strictEqual(f.calls.length, 4);
    for (const c of f.calls) assert.ok(c.includes('/chart/ARB11841-USD?'), c);
  });

  it('surfaces HTTP 429 as HttpError', async () => {
    const f = mockFetch([['/v8/', { status: 429 }]]);
    await assert.rejects(new YahooProvider(f).getQuote('AAPL', 'US'), (e: unknown) => e instanceof HttpError && e.status === 429);
  });
});

describe('Yahoo ISIN search', () => {
  const found = (...quotes: Array<{ symbol?: unknown; quoteType?: unknown }>) => ({ quotes });
  const equity = (symbol: string) => ({ symbol, quoteType: 'EQUITY' });

  it('checks the shape and the check digit', () => {
    for (const ok of ['INE002A01018', 'INF204KB14I2', 'US0378331005', 'US0846707026']) assert.ok(isValidIsin(ok), ok);
    for (const bad of ['', 'INE002A01019', 'US0378331006', 'INE002A0101', 'INE002A010180', '1NE002A01018', 'ine002a01018', 'US03783310O5']) {
      assert.ok(!isValidIsin(bad), bad);
    }
  });

  it('maps the answer to a symbol and market', async () => {
    for (const [isin, expected] of [
      ['INE002A01018', { symbol: 'RELIANCE', market: 'NSE' }],
      ['INE155A01022', { symbol: 'TMPV', market: 'BSE' }],
      ['US0846707026', { symbol: 'BRK.B', market: 'US' }],
    ] as const) {
      const f = mockFetch([[`/v1/finance/search?q=${isin}&quotesCount=5&newsCount=0`, { body: fixture(`yahoo/search.${isin}.json`) }]]);
      assert.deepStrictEqual(await new YahooProvider(f).findIsin(` ${isin.toLowerCase()} `), expected);
      assert.strictEqual(f.headers[0]['User-Agent'], YAHOO_USER_AGENT);
    }
  });

  it('gives nothing when Yahoo knows no listing', () => {
    assert.strictEqual(parseYahooIsinSearch(fixture('yahoo/search.none.json'), 'INE002A01018'), undefined);
  });

  it("refuses Yahoo's fund codes for an Indian ISIN, whatever type it gives them", () => {
    const search = (...quotes: Array<[symbol: string, quoteType: string]>) => parseYahooIsinSearch({ quotes: quotes.map(([symbol, quoteType]) => ({ symbol, quoteType })) }, 'INF879O01027');
    for (const type of ['MUTUALFUND', 'EQUITY', 'ETF']) assert.strictEqual(search(['0P0000YWL1.BO', type], ['0P0000YWL1.NS', type]), undefined, type);
    // Exchange-traded funds have a fund's ISIN too, and Yahoo does not always call them ETF.
    for (const type of ['MUTUALFUND', 'EQUITY', 'ETF']) assert.deepStrictEqual(search(['0P0000YWL1.BO', type], ['NIFTYBEES.BO', type]), { symbol: 'NIFTYBEES', market: 'BSE' }, type);
  });

  it('does not send a malformed ISIN', async () => {
    const f = mockFetch([]);
    assert.strictEqual(await new YahooProvider(f).findIsin('INE002A01019'), undefined);
    assert.strictEqual(await new YahooProvider(f).findIsin('Jane Doe'), undefined);
    assert.strictEqual(f.calls.length, 0);
  });

  it('prefers NSE over BSE and ignores other exchanges and kinds', () => {
    const india = 'INE002A01018';
    assert.deepStrictEqual(parseYahooIsinSearch(found(equity('RIGD.IL'), equity('ABC.BO'), equity('ABC.NS')), india), { symbol: 'ABC', market: 'NSE' });
    assert.strictEqual(parseYahooIsinSearch(found(equity('RIGD.IL'), equity('ABC')), india), undefined);
    assert.strictEqual(parseYahooIsinSearch(found(equity('NOT A SYMBOL.NS')), india), undefined);
    const us = 'US0378331005';
    assert.deepStrictEqual(parseYahooIsinSearch(found(equity('AAPL.MX'), equity('APC.DE'), equity('AAPL')), us), { symbol: 'AAPL', market: 'US' });
    assert.strictEqual(parseYahooIsinSearch(found(equity('AAPL.MX'), equity('AAPL.NS')), us), undefined);
    assert.strictEqual(parseYahooIsinSearch(found({ symbol: 'BTC-USD', quoteType: 'CRYPTOCURRENCY' }, { symbol: 5, quoteType: 'EQUITY' }, { quoteType: 'EQUITY' }), us), undefined);
    assert.strictEqual(parseYahooIsinSearch(found(equity('ASML')), 'NL0010273215'), undefined, 'the US shares have another ISIN');
  });

  it('fails, rather than finding nothing, on an unreadable answer or an HTTP error', async () => {
    assert.throws(() => parseYahooIsinSearch({}, 'INE002A01018'), /unreadable/);
    assert.throws(() => parseYahooIsinSearch(null, 'INE002A01018'), /unreadable/);
    const f = mockFetch([['/search', { status: 429 }]]);
    await assert.rejects(new YahooProvider(f).findIsin('INE002A01018'), (e: unknown) => e instanceof HttpError && e.status === 429);
  });
});

describe('Finnhub provider', () => {
  it('parses c/d/dp/pc', () => {
    const q = parseFinnhubQuote(fixture('finnhub/quote.AAPL.json'), 'AAPL');
    assert.strictEqual(q.price, 261.74);
    assert.strictEqual(q.prevClose, 262.94);
    assert.strictEqual(q.change, -1.2);
    assert.strictEqual(q.changePercent, -0.4564);
    assert.strictEqual(q.source, 'finnhub');
    assert.strictEqual(q.time, 1582641000 * 1000);
  });

  it('treats c === 0 as an unknown symbol, and an unreadable answer as a failure', () => {
    assert.throws(() => parseFinnhubQuote(fixture('finnhub/quote.unknown.json'), 'ZZZ'), NotFoundError);
    for (const bad of [null, {}, { c: 'x' }]) assert.throws(() => parseFinnhubQuote(bad, 'ZZZ'), (e: unknown) => !(e instanceof NotFoundError) && /no data/.test((e as Error).message));
  });

  it('only supports US/crypto and only with a key', () => {
    const f = mockFetch([]);
    assert.strictEqual(new FinnhubProvider(f, () => undefined).supports('US'), false);
    const p = new FinnhubProvider(f, () => 'k');
    assert.strictEqual(p.supports('US'), true);
    assert.strictEqual(p.supports('CRYPTO'), true);
    assert.strictEqual(p.supports('NSE'), false);
    assert.strictEqual(p.supports('BSE'), false);
  });

  it('builds the request URL with symbol and token', async () => {
    const f = mockFetch([['finnhub.io/api/v1/quote', { body: fixture('finnhub/quote.AAPL.json') }]]);
    const p = new FinnhubProvider(f, () => 'sekret key');
    await p.getQuote('BTC', 'CRYPTO');
    assert.ok(f.calls[0].includes('symbol=BINANCE%3ABTCUSDT'));
    assert.ok(f.calls[0].includes('token=sekret%20key'));
  });
});

describe('getJson', () => {
  it('times out slow requests', async () => {
    const slow = (_u: string, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))));
    await assert.rejects(getJson('http://x', slow as never, {}, 20), /timed out/);
  });
});
