import * as assert from 'assert';
import { fixture, mockFetch } from '../helpers';
import { MarketDataService } from '../../src/market/marketData';
import { HttpError, NotFoundError } from '../../src/market/http';
import { saysMissing } from '../../src/market/yahoo';

const YAHOO_AAPL = ['/chart/AAPL?', { body: fixture('yahoo/AAPL.1d.json') }] as const;
const FINNHUB_OK = ['finnhub.io', { body: fixture('finnhub/quote.AAPL.json') }] as const;

function svc(routes: Parameters<typeof mockFetch>[0], key?: string, extra: Partial<ConstructorParameters<typeof MarketDataService>[0]> = {}) {
  const f = mockFetch(routes);
  return { f, s: new MarketDataService({ fetch: f, getFinnhubKey: () => key, ...extra }) };
}

describe('MarketDataService', () => {
  it('uses Yahoo when no Finnhub key is set', async () => {
    const { f, s } = svc([YAHOO_AAPL, FINNHUB_OK]);
    const q = await s.getQuote({ symbol: 'AAPL', market: 'US' });
    assert.strictEqual(q.source, 'yahoo');
    assert.ok(f.calls.every((c) => !c.includes('finnhub')));
  });

  it('prefers Finnhub for US/crypto when keyed', async () => {
    const { f, s } = svc([FINNHUB_OK, YAHOO_AAPL], 'k');
    const q = await s.getQuote({ symbol: 'AAPL', market: 'US' });
    assert.strictEqual(q.source, 'finnhub');
    assert.strictEqual(f.calls.length, 1);
  });

  it('always uses Yahoo for NSE/BSE even with a key', async () => {
    const { f, s } = svc([['/chart/RELIANCE.NS', { body: fixture('yahoo/RELIANCE.NS.1d.json') }], FINNHUB_OK], 'k');
    const q = await s.getQuote({ symbol: 'RELIANCE', market: 'NSE' });
    assert.strictEqual(q.source, 'yahoo');
    assert.ok(f.calls.every((c) => !c.includes('finnhub')));
  });

  for (const [name, route] of [
    ['401', { status: 401 }],
    ['403', { status: 403 }],
    ['429', { status: 429 }],
    ['500', { status: 500 }],
    ['c === 0', { body: fixture('finnhub/quote.unknown.json') }],
    ['network error', { throws: new Error('ECONNRESET') }],
  ] as const) {
    it(`falls back to Yahoo when Finnhub fails (${name})`, async () => {
      const { s } = svc([['finnhub.io', route], YAHOO_AAPL], 'k');
      const q = await s.getQuote({ symbol: 'AAPL', market: 'US' });
      assert.strictEqual(q.source, 'yahoo');
      assert.strictEqual(q.price, 347.725);
    });
  }

  it('reports the Finnhub issue kind', async () => {
    const { s } = svc([['finnhub.io', { status: 401 }], YAHOO_AAPL], 'k');
    await s.getQuote({ symbol: 'AAPL', market: 'US' });
    assert.strictEqual(s.getFinnhubIssue(), 'rejected');
    const r = svc([['finnhub.io', { status: 429 }], YAHOO_AAPL], 'k');
    await r.s.getQuote({ symbol: 'AAPL', market: 'US' });
    assert.strictEqual(r.s.getFinnhubIssue(), 'rate-limited');
  });

  it('does not report a symbol Finnhub does not cover as a Finnhub problem', async () => {
    const { s } = svc([['finnhub.io', { body: fixture('finnhub/quote.unknown.json') }], YAHOO_AAPL], 'k');
    await s.getQuote({ symbol: 'AAPL', market: 'US' });
    assert.strictEqual(s.getFinnhubIssue(), undefined);
  });

  it('fails only when both providers fail; NotFound propagates', async () => {
    const { s } = svc([['finnhub.io', { status: 500 }], ['/chart/', { body: fixture('yahoo/notfound.json') }]], 'k');
    await assert.rejects(s.getQuote({ symbol: 'ZZZZ', market: 'US' }), NotFoundError);
  });

  it('caches quotes within a cycle and refetches after clearQuoteCache', async () => {
    const { f, s } = svc([YAHOO_AAPL]);
    await Promise.all([s.getQuote({ symbol: 'AAPL', market: 'US' }), s.getQuote({ symbol: 'aapl', market: 'US' })]);
    await s.getQuote({ symbol: 'AAPL', market: 'US' });
    assert.strictEqual(f.calls.length, 1);
    s.clearQuoteCache();
    await s.getQuote({ symbol: 'AAPL', market: 'US' });
    assert.strictEqual(f.calls.length, 2);
    await s.getQuote({ symbol: 'AAPL', market: 'US' }, { fresh: true });
    assert.strictEqual(f.calls.length, 3);
  });

  it('does not cache failures', async () => {
    let n = 0;
    const { f, s } = svc([['/chart/AAPL', () => (n++ === 0 ? { status: 500 } : { body: fixture('yahoo/AAPL.1d.json') })]]);
    await assert.rejects(s.getQuote({ symbol: 'AAPL', market: 'US' }));
    await s.getQuote({ symbol: 'AAPL', market: 'US' });
    assert.strictEqual(f.calls.length, 2);
  });

  it('fetches USDINR and falls back to the last known rate', async () => {
    let fail = false;
    const { s } = svc([['USDINR%3DX', () => (fail ? { status: 500 } : { body: fixture('yahoo/USDINR.1d.json') })]]);
    assert.deepStrictEqual(await s.getFxRate(), { rate: 94.93, stale: false });
    fail = true;
    s.clearQuoteCache();
    assert.deepStrictEqual(await s.getFxRate(), { rate: 94.93, stale: true });
    const none = svc([['USDINR', { status: 500 }]]);
    await assert.rejects(none.s.getFxRate());
  });

  it('returns index quotes with per-index errors', async () => {
    const { s } = svc([
      ['%5EGSPC', { body: fixture('yahoo/GSPC.1d.json') }],
      ['/chart/', { status: 500 }],
    ]);
    const res = await s.getIndexQuotes();
    assert.strictEqual(res.length, 6);
    const sp = res.find((r) => r.index.name === 'S&P 500')!;
    assert.strictEqual(sp.quote?.price, 7623.68);
    assert.ok(res.find((r) => r.index.name === 'NIFTY 50')!.error);
  });

  it('caches history for an hour and serves stale history when a refetch fails', async () => {
    let t = 1_000_000;
    let fail = false;
    const { f, s } = svc([['range=1mo', () => (fail ? { status: 500 } : { body: fixture('yahoo/AAPL.1mo.json') })]], undefined, { now: () => t });
    const ref = { symbol: 'AAPL', market: 'US' } as const;
    const h1 = await s.getHistory(ref);
    assert.strictEqual(h1.length, 22);
    t += 30 * 60_000;
    await s.getHistory(ref);
    assert.strictEqual(f.calls.length, 1);
    t += 31 * 60_000;
    fail = true;
    const h3 = await s.getHistory(ref);
    assert.strictEqual(f.calls.length, 2);
    assert.strictEqual(h3.length, 22, 'stale data served');
  });

  it('falls back to the NSE series when BSE history is sparse', async () => {
    const sparse = { chart: { result: [{ meta: { gmtoffset: 19800 }, timestamp: [1792751372], indicators: { quote: [{ close: [1190] }] } }], error: null } };
    const { f, s } = svc([
      ['/RELIANCE.BO?', { body: sparse }],
      ['/RELIANCE.NS?', { body: fixture('yahoo/RELIANCE.NS.1mo.json') }],
    ], undefined, { now: () => 1_792_751_372_000 });
    const h = await s.getHistory({ symbol: 'RELIANCE', market: 'BSE' });
    assert.strictEqual(h.length, 21);
    assert.strictEqual(f.calls.length, 2);
  });
});

describe('MarketDataService: a sparse BSE series and the NSE listing with the same letters', () => {
  const REF = { symbol: 'ZEAL', market: 'BSE' } as const;
  const HOUR = 3_600_000;
  const NOW = Date.UTC(2026, 9, 23, 8); // Friday 23 October 2026, 13:30 in India
  type Bars = Array<[hoursAgo: number, close: number]>;
  const series = (bars: Bars) => ({
    chart: { result: [{ meta: { gmtoffset: 19800 }, timestamp: bars.map(([h]) => (NOW - h * HOUR) / 1000), indicators: { quote: [{ close: bars.map(([, c]) => c) }] } }], error: null },
  });
  const quoteAt = (price: number, hoursAgo = 0) => ({ body: { chart: { result: [{ meta: { currency: 'INR', regularMarketPrice: price, regularMarketTime: (NOW - hoursAgo * HOUR) / 1000 } }], error: null } } });
  /** 21 NSE bars, `step` hours apart, all at one price, the last one `ago` hours old. */
  const nseAt = (price: number, step: number, ago = 0): Bars => Array.from({ length: 21 }, (_, i) => [ago + (20 - i) * step, price]);

  type Load = (s: MarketDataService) => Promise<Array<{ close: number }>>;
  const CHARTS: Array<[name: string, step: number, load: Load]> = [
    ['1M', 24, (s) => s.getHistory(REF, '1mo')],
    ['3M', 24, (s) => s.getHistory(REF, '3mo')],
    ['1D', 0.25, (s) => s.getIntraday(REF)],
  ];
  function setup(bse: Bars, nse: Bars, quote: Parameters<typeof mockFetch>[0][number][1]) {
    const t = { now: NOW };
    return { t, ...svc([['/ZEAL.BO?range=1d', quote], ['/ZEAL.BO?', { body: series(bse) }], ['/ZEAL.NS?', { body: series(nse) }]], undefined, { now: () => t.now }) };
  }
  const NO_QUOTE = { status: 500 };

  for (const [name, step, load] of CHARTS) {
    const closes = async (bse: Bars, nse: Bars, quote: Parameters<typeof setup>[2]) => [...new Set((await load(setup(bse, nse, quote).s)).map((c) => c.close))];

    it(`${name}: a trade both have at the same time decides, without asking for a quote`, async () => {
      for (const same of [95.1, 104.9]) assert.deepStrictEqual(await closes([[0, 100]], nseAt(same, step), NO_QUOTE), [same]);
      for (const other of [94, 105.5, 9.8, 170]) {
        const { f, s } = setup([[0, 100]], nseAt(other, step), quoteAt(other));
        assert.deepStrictEqual((await load(s)).map((c) => c.close), [100], String(other));
        assert.strictEqual(f.calls.length, 2);
      }
    });

    it(`${name}: otherwise the quote does, which may be a day apart`, async () => {
      const nse = (price: number) => nseAt(price, step, 24);
      for (const same of [85, 120]) assert.deepStrictEqual(await closes([], nse(same), quoteAt(100)), [same]);
      for (const other of [9.8, 60, 170]) assert.deepStrictEqual(await closes([], nse(other), quoteAt(100)), [], String(other));
      assert.deepStrictEqual(await closes([], nseAt(110, step), quoteAt(100)), [], 'at the same time they have to be closer');
    });

    it(`${name}: a price of 0 or below proves nothing, on either side`, async () => {
      for (const bad of [0, -1]) {
        assert.deepStrictEqual(await closes([[0, bad]], nseAt(101, step), NO_QUOTE), [101], `BSE ${bad}`);
        assert.deepStrictEqual(await closes([[0, 100]], [...nseAt(101, step, step), [0, bad]], NO_QUOTE), [101, bad], `NSE ${bad}`);
        assert.deepStrictEqual(await closes([], nseAt(101, step), quoteAt(bad)), [101], `quote ${bad}`);
      }
    });

    it(`${name}: a day or more apart, up to 25 % is the same share`, async () => {
      for (const same of [75.1, 124.9]) assert.deepStrictEqual(await closes([], nseAt(same, step, 24), quoteAt(100)), [same]);
      for (const other of [74.9, 125.1]) assert.deepStrictEqual(await closes([], nseAt(other, step, 24), quoteAt(100)), [], String(other));
    });

    it(`${name}: the last trade both have at the same time decides, not the first`, async () => {
      const bse: Bars = [[step, 100], [0, 100]];
      const nse = (first: number, last: number): Bars => [...nseAt(100, step, 2 * step), [step, first], [0, last]];
      assert.deepStrictEqual(await closes(bse, nse(100, 170), NO_QUOTE), [100], 'the last differs: BSE is kept');
      assert.strictEqual((await load(setup(bse, nse(170, 100), NO_QUOTE).s)).length, 23, 'the last agrees: NSE is used');
    });

    it(`${name}: a quote from before the series proves nothing`, async () => {
      assert.deepStrictEqual(await closes([], nseAt(170, step), quoteAt(100, 24 * 400)), [170]);
    });

    for (const status of [500, 429]) {
      it(`${name}: uses the NSE series when the quote fails with ${status}, also after the cache time`, async () => {
        const { t, s } = setup([], nseAt(101, step), { status });
        assert.strictEqual((await load(s)).length, 21);
        assert.strictEqual((await load(s)).length, 21);
        t.now += 61 * 60_000;
        assert.strictEqual((await load(s)).length, 21);
      });
    }
  }

  it('1D: trades up to half an hour apart count as the same time', async () => {
    // 10 % apart: another company at the same time, the same one a day apart. The quote cannot be had.
    const points = (minutes: number) => setup([[0, 100]], nseAt(110, 0.25, minutes / 60), NO_QUOTE).s.getIntraday(REF);
    assert.strictEqual((await points(20)).length, 1, '20 minutes: BSE is kept');
    assert.strictEqual((await points(40)).length, 21, '40 minutes: NSE is used');
  });

  it('1M and 3M agree when the only day both have is older than a month', async () => {
    const old: Bars = [[40 * 24, 100]];
    const nse: Bars = [[40 * 24, 170], ...nseAt(101, 24)];
    const { s } = setup(old, nse, quoteAt(100));
    assert.strictEqual((await s.getHistory(REF, '3mo')).at(-1)!.close, 101);
    const month = setup([], nseAt(101, 24), quoteAt(100)).s;
    assert.strictEqual((await month.getHistory(REF, '1mo')).at(-1)!.close, 101);
  });
});

describe('MarketDataService: checking a symbol with both providers', () => {
  const REF = { symbol: 'ABC', market: 'US' } as const;
  const UNKNOWN = { status: 404 };
  const check = (yahoo: { status: number }, finnhub: Parameters<typeof mockFetch>[0][number][1]) => svc([['finnhub.io', finnhub], ['/chart/', yahoo]], 'k').s.checkQuote(REF);

  it('is missing only when both say so', async () => {
    await assert.rejects(check(UNKNOWN, { body: fixture('finnhub/quote.unknown.json') }), saysMissing);
    await assert.rejects(check(UNKNOWN, { status: 429 }), (e: unknown) => e instanceof HttpError && e.status === 429);
    await assert.rejects(check(UNKNOWN, { throws: new Error('ECONNRESET') }), /ECONNRESET/);
    await assert.rejects(check({ status: 500 }, { body: fixture('finnhub/quote.unknown.json') }), (e: unknown) => e instanceof HttpError && e.status === 500);
  });

  it('is not missing when Yahoo is rate limited and Finnhub does not know the symbol', async () => {
    await assert.rejects(check({ status: 429 }, { body: fixture('finnhub/quote.unknown.json') }), (e: unknown) => e instanceof HttpError && e.status === 429 && !saysMissing(e));
  });

  it('goes by Yahoo alone when the Finnhub key is rejected', async () => {
    for (const status of [401, 403]) await assert.rejects(check(UNKNOWN, { status }), saysMissing);
  });
});

describe('MarketDataService ISIN search', () => {
  const FOUND = ['/v1/finance/search', { body: fixture('yahoo/search.INE002A01018.json') }] as const;

  it('asks Yahoo once for the same ISIN, also with a Finnhub key', async () => {
    const { f, s } = svc([FOUND], 'k');
    const [a, b] = await Promise.all([s.findIsin('INE002A01018'), s.findIsin('ine002a01018 ')]);
    assert.deepStrictEqual(a, { symbol: 'RELIANCE', market: 'NSE' });
    assert.deepStrictEqual(b, a);
    await s.findIsin('INE002A01018');
    assert.strictEqual(f.calls.length, 1);
  });

  it('keeps a listing for an hour, or until everything is cleared', async () => {
    let t = 0;
    const { f, s } = svc([FOUND], undefined, { now: () => t });
    await s.findIsin('INE002A01018');
    t = 59 * 60_000;
    await s.findIsin('INE002A01018');
    assert.strictEqual(f.calls.length, 1);
    s.clearAll();
    await s.findIsin('INE002A01018');
    assert.strictEqual(f.calls.length, 2);
  });

  it('asks again after a failure', async () => {
    let n = 0;
    const { s } = svc([['/v1/finance/search', () => (n++ === 0 ? { status: 500 } : FOUND[1])]]);
    await assert.rejects(s.findIsin('INE002A01018'));
    assert.deepStrictEqual(await s.findIsin('INE002A01018'), { symbol: 'RELIANCE', market: 'NSE' });
  });

  it('shares the back-off after an HTTP 429 with the quotes', async () => {
    const { f, s } = svc([['/v1/finance/search', { status: 429 }], YAHOO_AAPL], undefined, { now: () => 0 });
    await assert.rejects(s.findIsin('INE002A01018'), /429/);
    await assert.rejects(s.findIsin('US0378331005'), /429/);
    await assert.rejects(s.getQuote({ symbol: 'AAPL', market: 'US' }), /429/);
    assert.strictEqual(f.calls.length, 1);
  });
});

describe('MarketDataService rate limiting', () => {
  it('stops calling Yahoo for a while after an HTTP 429, then resumes', async () => {
    let t = 1_000_000;
    let limited = true;
    const f = mockFetch([['/chart/', () => (limited ? { status: 429 } : { body: fixture('yahoo/AAPL.1d.json') })]]);
    const s = new MarketDataService({ fetch: f, getFinnhubKey: () => undefined, now: () => t });
    await assert.rejects(s.getQuote({ symbol: 'AAPL', market: 'US' }, { fresh: true }));
    assert.strictEqual(f.calls.length, 1);
    t += 10_000;
    await assert.rejects(s.getQuote({ symbol: 'AAPL', market: 'US' }, { fresh: true }), /429/);
    await assert.rejects(s.getQuote({ symbol: 'MSFT', market: 'US' }, { fresh: true }), /429/);
    assert.strictEqual(f.calls.length, 1, 'no network traffic while backing off');
    limited = false;
    t += 25_000; // past the 30s back-off
    const q = await s.getQuote({ symbol: 'AAPL', market: 'US' }, { fresh: true });
    assert.strictEqual(q.price, 347.725);
    assert.strictEqual(f.calls.length, 2);
  });

  it('a Finnhub 429 sends later quotes straight to Yahoo without retrying Finnhub', async () => {
    const f = mockFetch([['finnhub.io', { status: 429 }], YAHOO_AAPL_ROUTE]);
    const s = new MarketDataService({ fetch: f, getFinnhubKey: () => 'k', now: () => 0 });
    await s.getQuote({ symbol: 'AAPL', market: 'US' }, { fresh: true });
    await s.getQuote({ symbol: 'AAPL', market: 'US' }, { fresh: true });
    await s.getQuote({ symbol: 'AAPL', market: 'US' }, { fresh: true });
    assert.strictEqual(f.calls.filter((c) => c.includes('finnhub.io')).length, 1);
    assert.strictEqual(f.calls.filter((c) => c.includes('yahoo')).length, 3);
    assert.strictEqual(s.getFinnhubIssue(), 'rate-limited');
  });
});

const YAHOO_AAPL_ROUTE = ['/chart/AAPL?', { body: fixture('yahoo/AAPL.1d.json') }] as const;
