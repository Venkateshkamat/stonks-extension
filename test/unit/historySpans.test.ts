/** The daily history cache with its two spans: a month is served from three, never the other way round. */
import * as assert from 'assert';
import { MarketDataService } from '../../src/market/marketData';
import { monthSpanStart } from '../../src/market/yahoo';
import { DailyClose, HistorySpan, SymbolRef } from '../../src/types';
import { fakeYahoo, utc } from '../visualsHelpers';
import { mockFetch, Route } from '../helpers';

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
    assert.deepStrictEqual(counts(), [1, 1], 'a month is not enough for a quarter');
    assert.ok(quarter.length > 2 * month.length);
    assert.deepStrictEqual(quarter.slice(-month.length), month);
  });

  it("'1mo' is served from a fresh '3mo'", async () => {
    const { market, counts, wait } = service();
    const quarter = await market.getHistory(TCS, '3mo');
    wait(59);
    assert.strictEqual(await market.getHistory({ symbol: 'tcs.ns', market: 'NSE' }, '1mo'), quarter);
    assert.deepStrictEqual(counts(), [0, 1]);
  });

  it("'1mo' is served from a '3mo' that is on its way", async () => {
    const { market, counts, yahoo } = service();
    yahoo.holdHistory = true;
    const both = Promise.all([market.getHistory(TCS, '3mo'), market.getHistory(TCS, '1mo')]);
    await yahoo.release();
    const [quarter, month] = await both;
    assert.strictEqual(month, quarter);
    assert.deepStrictEqual(counts(), [0, 1]);
  });

  it("'3mo' does not wait for or use a '1mo' that is on its way", async () => {
    const { market, counts, yahoo } = service();
    yahoo.holdHistory = true;
    const both = Promise.all([market.getHistory(TCS, '1mo'), market.getHistory(TCS, '3mo')]);
    await yahoo.release();
    const [month, quarter] = await both;
    assert.ok(quarter.length > month.length);
    assert.deepStrictEqual(counts(), [1, 1]);
  });

  it('concurrent requests for one span share one fetch', async () => {
    const { market, counts } = service();
    await Promise.all([market.getHistory(TCS, '3mo'), market.getHistory(TCS, '3mo'), market.getHistory(TCS, '3mo')]);
    assert.deepStrictEqual(counts(), [0, 1]);
  });

  it('each span expires after an hour, and an expired quarter no longer stands in for a month', async () => {
    const { market, counts, wait } = service();
    await market.getHistory(TCS, '3mo');
    wait(59);
    await market.getHistory(TCS, '3mo');
    assert.deepStrictEqual(counts(), [0, 1]);
    wait(1);
    await market.getHistory(TCS, '1mo');
    assert.deepStrictEqual(counts(), [1, 1]);
    await market.getHistory(TCS, '3mo');
    assert.deepStrictEqual(counts(), [1, 2]);
    wait(60);
    await market.getHistory(TCS, '3mo');
    assert.deepStrictEqual(counts(), [1, 3]);
  });

  it("a failed '3mo' refetch serves the old quarter, and tries again after a minute", async () => {
    const { market, counts, wait, yahoo } = service();
    const quarter = await market.getHistory(TCS, '3mo');
    wait(61);
    yahoo.fail = () => true;
    assert.strictEqual(await market.getHistory(TCS, '3mo'), quarter);
    assert.strictEqual(await market.getHistory(TCS, '3mo'), quarter);
    assert.deepStrictEqual(counts(), [0, 2], 'not hammered');
    yahoo.fail = () => false;
    wait(2);
    assert.notStrictEqual(await market.getHistory(TCS, '3mo'), quarter);
    assert.deepStrictEqual(counts(), [0, 3]);
  });

  it("a failed '1mo' fetch falls back on the expired quarter", async () => {
    const { market, counts, wait, yahoo } = service();
    const quarter = await market.getHistory(TCS, '3mo');
    wait(61);
    yahoo.fail = () => true;
    assert.strictEqual(await market.getHistory(TCS, '1mo'), quarter);
    assert.deepStrictEqual(counts(), [1, 1]);
  });

  it("a '3mo' that fails never passes a month off as a quarter; the month stays available", async () => {
    const { market, yahoo } = service();
    const month = await market.getHistory(TCS, '1mo');
    yahoo.fail = (url) => url.includes('range=3mo');
    await assert.rejects(market.getHistory(TCS, '3mo'), /500/);
    assert.strictEqual(await market.getHistory(TCS, '1mo'), month);
    assert.strictEqual(market.cachedMonth(TCS), month);
    assert.strictEqual(market.cachedMonth({ symbol: 'INFY', market: 'NSE' }), undefined);
  });

  it("a '1mo' that joined a failing '3mo' gets the old month, or the error when there is none", async () => {
    const { market, wait, yahoo } = service();
    const month = await market.getHistory(TCS, '1mo');
    wait(61);
    const infy: SymbolRef = { symbol: 'INFY', market: 'NSE' };
    yahoo.holdHistory = true;
    yahoo.fail = () => true;
    const results = Promise.allSettled([TCS, infy].flatMap((ref) => [market.getHistory(ref, '3mo'), market.getHistory(ref, '1mo')]));
    await yahoo.release();
    const [q1, m1, q2, m2] = await results;
    assert.deepStrictEqual([q1.status, m1.status, q2.status, m2.status], ['rejected', 'fulfilled', 'rejected', 'rejected']);
    assert.strictEqual((m1 as PromiseFulfilledResult<unknown>).value, month);
  });

  describe('sparse BSE listings use the NSE series', () => {
    const now = utc('2026-10-27T12:00:00');
    /** A listing with a close on each of these days ago, `price` + the days ago (which tells the listings apart). */
    const listing = (daysAgo: number[], price: number) => (month: boolean): Route => {
      const days = daysAgo.filter((d) => !month || d <= 30).sort((a, b) => b - a); // '1mo' starts on 27 Sep, 30 days ago
      const result = { meta: { gmtoffset: 0 }, timestamp: days.map((d) => now / 1000 - d * 86_400), indicators: { quote: [{ close: days.map((d) => price + d) }] } };
      return { body: { chart: { result: [result], error: null } } };
    };
    const every = (step: number, from: number, to: number) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
    const nse = listing(every(1, 0, 91), 2000);

    async function load(bse: number[], span: HistorySpan) {
      const own = listing(bse, 1000);
      const fetch = mockFetch(
        (['1mo', '3mo'] as const).flatMap((s): Array<[string, Route]> => [[`.BO?range=${s}`, own(s === '1mo')], [`.NS?range=${s}`, nse(s === '1mo')]]),
      );
      const market = new MarketDataService({ fetch, getFinnhubKey: () => undefined, now: () => now });
      return { closes: await market.getHistory({ symbol: 'TCS', market: 'BSE' }, span), calls: fetch.calls.length };
    }
    const from = (closes: DailyClose[]) => [...new Set(closes.map((c) => (c.close >= 2000 ? 'NSE' : 'BSE')))].join('+');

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
      ['nothing in the last month: only that month', every(1, 40, 91), 'BSE+NSE', 52 + 30, 2],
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
});
