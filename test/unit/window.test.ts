import * as assert from 'assert';
import { computeWindowTotals, windowStartDate } from '../../src/portfolio/window';
import { DailyClose, Holding, Quote } from '../../src/types';

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);
const hold = (id: string, market: Holding['market'], quantity: number, buyPrice: number, buyDate?: string): Holding => ({ id, symbol: id, market, quantity, buyPrice, buyDate });
const closes = (pairs: Array<[string, number]>): DailyClose[] => pairs.map(([date, close]) => ({ date, close }));
const quote = (price: number): Quote => ({ symbol: 'X', price, prevClose: price, change: 0, changePercent: 0, currency: 'USD', source: 'yahoo', time: 0 });

/** Window of 30 days ending 2026-10-27: it starts on 2026-09-27. */
const opts = { base: 'USD' as const, usdInr: 80, days: 30, today: '2026-10-27' };

describe('computeWindowTotals', () => {
  it('starts at the window start date: N calendar days before today', () => {
    assert.strictEqual(windowStartDate('2026-10-27', 30), '2026-09-27');
    assert.strictEqual(windowStartDate('2026-10-27', 15), '2026-10-12');
    assert.strictEqual(windowStartDate('2026-01-05', 15), '2025-12-21');
  });

  it('compares the live value with the last close on or before the window start', () => {
    // 09-27 is a Sunday: the Friday 09-25 close (341) is the start reference.
    const t = computeWindowTotals(
      [{ holding: hold('AAPL', 'US', 2, 100), quote: quote(350), closes: closes([['2026-09-24', 335], ['2026-09-25', 341], ['2026-09-28', 338], ['2026-10-26', 349]]) }],
      opts,
    );
    assert.strictEqual(t.start, 2 * 341);
    assert.strictEqual(t.current, 2 * 350);
    assert.strictEqual(t.change, 2 * 9);
    near(t.changePercent, (9 / 341) * 100);
    assert.deepStrictEqual([t.counted, t.skipped, t.days, t.currency], [1, 0, 30, 'USD']);
  });

  it('a close exactly on the window start date is used', () => {
    const t = computeWindowTotals([{ holding: hold('A', 'US', 1, 1), quote: quote(110), closes: closes([['2026-09-26', 90], ['2026-09-27', 100], ['2026-09-28', 105]]) }], opts);
    assert.strictEqual(t.start, 100);
  });

  it('a holding bought inside the window counts from its buy price, not from a close', () => {
    const items = [{ holding: hold('A', 'US', 10, 120, '2026-10-05'), quote: quote(150), closes: closes([['2026-09-25', 300], ['2026-10-20', 140]]) }];
    const t = computeWindowTotals(items, opts);
    assert.strictEqual(t.start, 10 * 120);
    assert.strictEqual(t.current, 10 * 150);
    near(t.changePercent, 25);
    // ... and it needs no history at all
    const noHistory = computeWindowTotals([{ ...items[0], closes: undefined }], opts);
    assert.strictEqual(noHistory.start, 1200);
    assert.strictEqual(noHistory.counted, 1);
  });

  it('a buy date on the window start day or before counts as held for the whole window', () => {
    const base = { quote: quote(150), closes: closes([['2026-09-25', 100]]) };
    assert.strictEqual(computeWindowTotals([{ ...base, holding: hold('A', 'US', 1, 999, '2026-09-27') }], opts).start, 100);
    assert.strictEqual(computeWindowTotals([{ ...base, holding: hold('A', 'US', 1, 999, '2026-01-01') }], opts).start, 100);
    assert.strictEqual(computeWindowTotals([{ ...base, holding: hold('A', 'US', 1, 999, '2026-09-28') }], opts).start, 999);
  });

  it('a holding without a buy date is held for the whole window', () => {
    const t = computeWindowTotals([{ holding: hold('A', 'US', 1, 999), quote: quote(150), closes: closes([['2026-09-25', 100]]) }], opts);
    assert.strictEqual(t.start, 100);
    assert.strictEqual(t.change, 50);
  });

  it('falls back to the earliest close when the history begins after the window start', () => {
    const t = computeWindowTotals([{ holding: hold('A', 'US', 1, 1), quote: quote(120), closes: closes([['2026-09-29', 100], ['2026-10-20', 110]]) }], opts);
    assert.strictEqual(t.start, 100);
  });

  it('leaves out holdings with no quote or no history, and counts them as skipped', () => {
    const t = computeWindowTotals(
      [
        { holding: hold('OK', 'US', 1, 1), quote: quote(110), closes: closes([['2026-09-25', 100]]) },
        { holding: hold('NOQUOTE', 'US', 1, 1), closes: closes([['2026-09-25', 100]]) },
        { holding: hold('NOHIST', 'US', 1, 1), quote: quote(110) },
        { holding: hold('EMPTY', 'US', 1, 1), quote: quote(110), closes: [] },
      ],
      opts,
    );
    assert.deepStrictEqual([t.counted, t.skipped], [1, 3]);
    assert.strictEqual(t.start, 100, 'start and current cover the same holdings');
    assert.strictEqual(t.current, 110);
  });

  it('with nothing countable the figure is zero and everything is skipped', () => {
    const t = computeWindowTotals([{ holding: hold('A', 'US', 1, 1), quote: quote(110) }], opts);
    assert.deepStrictEqual([t.start, t.current, t.change, t.changePercent, t.counted, t.skipped], [0, 0, 0, 0, 0, 1]);
  });

  it('converts mixed currencies at the current rate at both ends (asset performance only)', () => {
    const items = [
      { holding: hold('REL', 'NSE', 10, 1000), quote: quote(1100), closes: closes([['2026-09-25', 1000]]) },
      { holding: hold('AAPL', 'US', 2, 100), quote: quote(330), closes: closes([['2026-09-25', 300]]) },
    ];
    const inr = computeWindowTotals(items, { ...opts, base: 'INR' });
    assert.strictEqual(inr.start, 10 * 1000 + 2 * 300 * 80);
    assert.strictEqual(inr.current, 10 * 1100 + 2 * 330 * 80);
    near(inr.changePercent, ((11000 + 52800 - 10000 - 48000) / 58000) * 100);
    const usd = computeWindowTotals(items, opts);
    assert.strictEqual(usd.start, (10 * 1000) / 80 + 600);
    assert.strictEqual(usd.current, (10 * 1100) / 80 + 660);
    near(usd.changePercent, inr.changePercent);
  });

  it('skips a holding that needs a missing FX rate', () => {
    const items = [
      { holding: hold('REL', 'NSE', 1, 1), quote: quote(110), closes: closes([['2026-09-25', 100]]) },
      { holding: hold('AAPL', 'US', 1, 1), quote: quote(110), closes: closes([['2026-09-25', 100]]) },
    ];
    const t = computeWindowTotals(items, { ...opts, base: 'USD', usdInr: undefined });
    assert.deepStrictEqual([t.counted, t.skipped], [1, 1]);
    assert.strictEqual(t.start, 100);
  });

  it('computes the stocks and crypto groups independently', () => {
    const stock = { holding: hold('AAPL', 'US', 1, 1), quote: quote(110), closes: closes([['2026-09-25', 100]]) };
    const coin = { holding: hold('BTC', 'CRYPTO', 0.5, 1), quote: quote(80_000), closes: closes([['2026-09-26', 100_000], ['2026-09-27', 100_000]]) };
    near(computeWindowTotals([stock], opts).changePercent, 10);
    near(computeWindowTotals([coin], opts).changePercent, -20);
    const all = computeWindowTotals([stock, coin], opts);
    assert.strictEqual(all.start, 100 + 50_000);
    assert.strictEqual(all.current, 110 + 40_000);
  });
});
