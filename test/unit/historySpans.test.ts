/** The daily history cache with its two spans: neither span stands in for the other. */
import * as assert from 'assert';
import { MarketDataService } from '../../src/market/marketData';
import { monthSpanStart, parseYahooHistory } from '../../src/market/yahoo';
import { DailyClose, HistorySpan, SymbolRef } from '../../src/types';
import { fakeYahoo, historyDates, START_RULES, utc } from '../visualsHelpers';
import { fixture, mockFetch, Route } from '../helpers';

const MIN = 60_000;
const TCS: SymbolRef = { symbol: 'TCS', market: 'NSE' };

function service() {
  const yahoo = fakeYahoo();
  const market = new MarketDataService({ fetch: yahoo.fetch, getFinnhubKey: () => undefined, now: () => yahoo.clock.t });
  const counts = () => [yahoo.count('1mo'), yahoo.count('3mo')];
  const wait = (minutes: number) => (yahoo.clock.t += minutes * MIN);
  return { yahoo, market, counts, wait };
}

describe('MarketDataService history spans', () => {
  it('asks for a month unless told otherwise', async () => {
    const { market, counts } = service();
    const month = await market.getHistory(TCS);
    assert.deepStrictEqual(counts(), [1, 0]);
    const quarter = await market.getHistory(TCS, '3mo');
    assert.deepStrictEqual(counts(), [1, 1]);
    assert.ok(quarter.length > 2 * month.length);
    assert.deepStrictEqual(quarter.slice(-month.length), month);
  });

  it('neither span is answered with the other, nor kept waiting by it', async () => {
    const { market, counts, yahoo } = service();
    yahoo.holdHistory = true;
    const quarter = market.getHistory(TCS, '3mo');
    yahoo.holdHistory = false;
    const month = await market.getHistory(TCS, '1mo'); // the quarter is still out
    assert.deepStrictEqual(counts(), [1, 1]);
    await yahoo.release();
    assert.ok((await quarter).length > month.length);
    assert.strictEqual(await market.getHistory({ symbol: 'tcs.ns', market: 'NSE' }, '1mo'), month);
    assert.strictEqual(await market.getHistory(TCS, '3mo'), await quarter);
    assert.deepStrictEqual(counts(), [1, 1]);
  });

  for (const [span, other] of [['1mo', '3mo'], ['3mo', '1mo']] as Array<[HistorySpan, HistorySpan]>) {
    it(`${span}: concurrent requests are one, kept for an hour`, async () => {
      const { market, yahoo, wait } = service();
      const [a, b] = await Promise.all([market.getHistory(TCS, span), market.getHistory(TCS, span)]);
      assert.strictEqual(a, b);
      wait(59);
      assert.strictEqual(await market.getHistory(TCS, span), a);
      assert.strictEqual(yahoo.count(span), 1);
      wait(1);
      assert.notStrictEqual(await market.getHistory(TCS, span), a);
      assert.deepStrictEqual([yahoo.count(span), yahoo.count(other)], [2, 0]);
    });

    it(`${span}: a failed refetch serves the old series and tries again after a minute; the other span does not stand in`, async () => {
      const { market, yahoo, wait } = service();
      const old = await market.getHistory(TCS, span);
      wait(61);
      yahoo.fail = () => true;
      assert.strictEqual(await market.getHistory(TCS, span), old);
      assert.strictEqual(await market.getHistory(TCS, span), old);
      assert.strictEqual(yahoo.count(span), 2, 'not hammered');
      await assert.rejects(market.getHistory(TCS, other), /500/);
      yahoo.fail = () => false;
      wait(2);
      assert.notStrictEqual(await market.getHistory(TCS, span), old);
      assert.strictEqual(yahoo.count(span), 3);
    });
  }

  describe('sparse BSE listings use the NSE series', () => {
    const now = utc('2026-10-27T12:00:00');
    /** A listing with a close on each of these days ago, `price` + the days ago (which tells the listings apart). */
    const listing = (daysAgo: number[], price: number) => (month: boolean): Route => {
      const days = daysAgo.filter((d) => !month || d <= 30).sort((a, b) => b - a); // '1mo' starts on 27 Sep, 30 days ago
      const result = { meta: { gmtoffset: 0 }, timestamp: days.map((d) => now / 1000 - d * 86_400), indicators: { quote: [{ close: days.map((d) => price + d) }] } };
      return { body: { chart: { result: [result], error: null } } };
    };
    const every = (step: number, from: number, to: number) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
    const nse = listing(every(1, 0, 91), 10_100);

    /** The BSE price, close enough to the NSE one to be the same share. */
    const quote: Route = { body: { chart: { result: [{ meta: { currency: 'INR', regularMarketPrice: 10_000 } }], error: null } } };

    async function load(bse: number[], span: HistorySpan) {
      const own = listing(bse, 10_000);
      const fetch = mockFetch([
        ['.BO?range=1d', quote],
        ...(['1mo', '3mo'] as const).flatMap((s): Array<[string, Route]> => [[`.BO?range=${s}`, own(s === '1mo')], [`.NS?range=${s}`, nse(s === '1mo')]]),
      ]);
      const market = new MarketDataService({ fetch, getFinnhubKey: () => undefined, now: () => now });
      return { closes: await market.getHistory({ symbol: 'TCS', market: 'BSE' }, span), calls: fetch.calls.length };
    }
    const from = (closes: DailyClose[]) => [...new Set(closes.map((c) => (c.close >= 10_100 ? 'NSE' : 'BSE')))].join('+');

    it('1mo: fewer than 5 days', async () => {
      for (const [days, source, length, calls] of [[4, 'NSE', 31, 2], [5, 'BSE', 5, 1]] as const) {
        const got = await load(every(1, 0, days - 1), '1mo');
        assert.deepStrictEqual([from(got.closes), got.closes.length, got.calls], [source, length, calls]);
      }
    });

    for (const [name, days, source, length, calls] of [
      ['fewer than 15 days, and fewer than 5 in the last month: all of it', every(7, 3, 90), 'NSE', 92, 2],
      ['15 days, 5 of them in the last month: none of it', every(6, 5, 89), 'BSE', 15, 1],
      ['fewer than 15 days, all in the last month: only the part before', every(1, 0, 13), 'NSE+BSE', 62 + 14, 2],
      ['nothing in the last month: only that month', every(1, 40, 91), 'BSE+NSE', 52 + 30, 3],
    ] as Array<[string, number[], string, number, number]>) {
      it(`3mo: ${name}`, async () => {
        const quarter = await load(days, '3mo');
        assert.deepStrictEqual([from(quarter.closes), quarter.closes.length, quarter.calls], [source, length, calls]);
        const start = monthSpanStart('BSE', now);
        const inMonth = (c: DailyClose[]) => c.filter((x) => x.date >= start);
        assert.deepStrictEqual(inMonth(quarter.closes), inMonth((await load(days, '1mo')).closes), "the last month is the '1mo' one");
      });
    }

    it('3mo: the BSE series stays when the NSE one fails', async () => {
      const fetch = mockFetch([['.BO?range=3mo', listing([1, 2, 3], 1000)(false)], ['.NS', { status: 500 }]]);
      const market = new MarketDataService({ fetch, getFinnhubKey: () => undefined, now: () => now });
      assert.strictEqual((await market.getHistory({ symbol: 'TCS', market: 'BSE' }, '3mo')).length, 3);
    });
  });
});

describe('monthSpanStart', () => {
  it("is the day after the same day a month ago, in the market's calendar", () => {
    const at = utc('2026-12-21T20:00:00'); // 15:00 on the 21st in New York, 01:30 on the 22nd in India
    assert.deepStrictEqual((['US', 'NSE', 'BSE', 'CRYPTO'] as const).map((m) => monthSpanStart(m, at)), ['2026-11-22', '2026-11-23', '2026-11-23', '2026-11-22']);
    assert.strictEqual(monthSpanStart('US', utc('2026-05-01T02:00:00')), '2026-04-02', 'still April in New York, but not in UTC');
    assert.strictEqual(monthSpanStart('NSE', utc('2026-03-31T20:00:00')), '2026-03-04', 'already April in India, but not in UTC');
  });

  it('errs on the late side when the month before is shorter, and crosses a new year', () => {
    const of = (date: string) => monthSpanStart('CRYPTO', utc(`${date}T12:00:00`));
    assert.deepStrictEqual(['2026-03-28', '2026-03-29', '2026-03-31', '2026-05-31', '2026-01-15'].map(of), ['2026-03-01', '2026-03-02', '2026-03-04', '2026-05-02', '2025-12-16']);
  });

  it('is reached by every one-month answer, whichever day it starts on: from there on the two spans hold the same days', () => {
    for (const rule of START_RULES) {
      for (let t = utc('2026-01-01T00:10:00'); t < utc('2027-01-01T00:00:00'); t += 5 * 60 * MIN) {
        for (const [symbol, market] of [['TCS.NS', 'NSE'], ['TCS.BO', 'BSE'], ['AAPL', 'US'], ['BTC-USD', 'CRYPTO']] as const) {
          const from = (months: number) => historyDates(symbol, months, t, rule).filter((d) => d >= monthSpanStart(market, t));
          assert.deepStrictEqual(from(1), from(3), `${rule} ${symbol} ${new Date(t).toISOString()}`);
        }
      }
    }
  }).timeout(20_000);
});

describe('the start rules of the fake Yahoo', () => {
  const first = (symbol: string, at: string, months = 1) => historyDates(symbol, months, utc(at), 'session')[0];

  it("'session' starts where real answers did", () => {
    const file = (symbol: string) => parseYahooHistory(fixture(`yahoo/${symbol}.1mo.json`), symbol).map((c) => c.date);
    for (const symbol of ['RELIANCE.NS', 'AAPL', 'BTC-USD']) assert.strictEqual(first(symbol, '2026-10-26T03:23:00'), file(symbol)[0], symbol);
    assert.deepStrictEqual([first('AAPL', '2026-12-22T01:59:00', 3), first('RELIANCE.NS', '2026-12-22T01:59:00', 3)], ['2026-09-22', '2026-09-21']); // seen live
    assert.strictEqual(first('AAPL', '2026-03-18T16:20:00'), '2026-02-19');
  });
});
