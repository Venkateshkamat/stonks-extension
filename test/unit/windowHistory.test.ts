import * as assert from 'assert';
import { fixture } from '../helpers';
import { setup } from '../controllerSetup';
import { FakeTimers } from '../fakeTimers';
import { MemoryQuoteCacheStorage, SharedQuoteCache } from '../../src/market/quoteCache';
import { PortfolioSnapshot } from '../../src/portfolio/controller';
import { buildStatusBarModel } from '../../src/statusBarModel';
import { Holding } from '../../src/types';

const utc = (s: string): number => Date.parse(`${s}Z`);
const MIN = 60_000;
const HOUR = 60 * MIN;
/** Tue 2026-10-27 noon UTC: the local date is the 27th anywhere from UTC-12 to UTC+11. 30D starts 09-27, 15D 10-12. */
const NOW = utc('2026-10-27T12:00:00');
const FX = 94.93;

type Routes = NonNullable<Parameters<typeof setup>[0]>['routes'];
const count = (calls: string[], needle: string): number => calls.filter((c) => c.includes(needle)).length;
const near = (a: number | undefined, b: number, eps = 1e-6) => assert.ok(a !== undefined && Math.abs(a - b) < eps, `${a} !~ ${b}`);
const lot = (symbol: string, market: Holding['market'], quantity: number, buyPrice = 1, buyDate?: string) => ({ symbol, market, quantity, buyPrice, buyDate });

async function seeded(opts: Parameters<typeof setup>[0] = {}) {
  const t = setup({ now: NOW, ...opts });
  await t.store.add(lot('RELIANCE', 'NSE', 10));
  await t.store.add(lot('AAPL', 'US', 2));
  await t.store.add(lot('BTC', 'CRYPTO', 0.5));
  return t;
}

describe('status bar history for 15D / 30D', () => {
  it('does not fetch any daily history for Total or 1D', async () => {
    for (const statusBarDuration of ['Total', '1D'] as const) {
      const { controller, fetch } = await seeded({ settings: { statusBarDuration } });
      await controller.refresh('manual');
      await controller.windowHistoryIdle();
      assert.strictEqual(count(fetch.calls, 'range=1mo'), 0, statusBarDuration);
      assert.strictEqual(controller.snapshot.window, undefined);
      assert.ok(controller.snapshot.groups.every((g) => g.window === undefined));
      controller.dispose();
    }
  });

  it('1D shows today\'s change from the quotes', async () => {
    const { controller } = await seeded({ settings: { statusBarDuration: '1D' } });
    await controller.refresh('manual');
    const m = buildStatusBarModel(controller.snapshot);
    assert.match(m.text, /^\$\(graph\) Stocks 1D [+-]\d+\.\d{2}% \| Crypto 1D [+-]\d+\.\d{2}%$/);
    controller.dispose();
  });

  it('30D: fetches each symbol\'s history once and computes the change per group and overall (mixed currencies)', async () => {
    const { controller, fetch } = await seeded({ settings: { statusBarDuration: '30D' } });
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    for (const sym of ['RELIANCE.NS', 'AAPL', 'BTC-USD']) assert.strictEqual(count(fetch.calls, `/chart/${sym}?range=1mo`), 1, sym);

    const s = controller.snapshot;
    assert.strictEqual(s.statusBarDuration, '30D');
    assert.strictEqual(s.window?.pending, false);
    // start refs: the closes on or before 2026-09-27 (RELIANCE and AAPL: Fri 09-25; BTC: Sun 09-27)
    const stocksStart = 10 * 1226 + 2 * 341.07000732421875 * FX;
    const stocksNow = 10 * 1190 + 2 * 347.725 * FX;
    const cryptoStart = 0.5 * 84458.0859375 * FX;
    const cryptoNow = 0.5 * 79481.87 * FX;
    const stocks = s.groups[0].window!.totals!;
    const crypto = s.groups[1].window!.totals!;
    near(stocks.changePercent, ((stocksNow - stocksStart) / stocksStart) * 100);
    near(crypto.changePercent, ((cryptoNow - cryptoStart) / cryptoStart) * 100);
    near(s.window!.totals!.changePercent, ((stocksNow + cryptoNow - stocksStart - cryptoStart) / (stocksStart + cryptoStart)) * 100);
    near(s.window!.totals!.change, stocksNow + cryptoNow - stocksStart - cryptoStart);
    assert.strictEqual(s.window!.totals!.skipped, 0);

    const m = buildStatusBarModel(s);
    assert.match(m.text, /^\$\(graph\) Stocks 30D [+-]\d+\.\d{2}% \| Crypto 30D [+-]\d+\.\d{2}%$/);
    assert.match(m.tooltip, /30-day P\/L: [+-]\d+\.\d{2}% \([+-]₹/);
    controller.dispose();
  });

  it('15D uses the closes on or before the 15-day window start', async () => {
    const { controller } = await seeded({ settings: { statusBarDuration: '15D' } });
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    const start = 10 * 1158.9000244140625 + 2 * 340.9700012207031 * FX; // 2026-10-12
    const now = 10 * 1190 + 2 * 347.725 * FX;
    near(controller.snapshot.groups[0].window!.totals!.changePercent, ((now - start) / start) * 100);
    assert.match(buildStatusBarModel(controller.snapshot).text, /Stocks 15D /);
    controller.dispose();
  });

  it('counts a holding bought inside the window from its buy price, and does not fetch its history', async () => {
    const { store, controller, fetch } = setup({ now: NOW, settings: { statusBarDuration: '30D' } });
    await store.add(lot('RELIANCE', 'NSE', 10, 1100, '2026-10-10'));
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    assert.strictEqual(count(fetch.calls, 'range=1mo'), 0, 'no history needed');
    near(controller.snapshot.window!.totals!.changePercent, ((1190 - 1100) / 1100) * 100);
    controller.dispose();
  });

  it('shows the quotes first and the windowed number when the history arrives', async () => {
    const { controller } = await seeded({ settings: { statusBarDuration: '30D' } });
    const seen: PortfolioSnapshot[] = [];
    controller.onDidUpdate((s) => seen.push(s));
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    const first = seen.find((s) => s.totals)!;
    assert.strictEqual(first.window?.pending, true, 'quotes are on screen while the history is still loading');
    assert.strictEqual(first.window?.totals, undefined);
    assert.match(buildStatusBarModel(first).text, /^\$\(graph\) Stocks 30D -- \| Crypto 30D --$/);
    const last = seen[seen.length - 1];
    assert.strictEqual(last.window?.pending, false);
    assert.ok(last.window?.totals);
    controller.dispose();
  });

  it('reuses the history for an hour across refresh cycles, and asks again after it', async () => {
    const { controller, fetch, clock } = await seeded({ settings: { statusBarDuration: '30D' } });
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    for (let i = 0; i < 3; i++) {
      clock.t += MIN;
      await controller.refresh('manual');
      await controller.windowHistoryIdle();
    }
    assert.strictEqual(count(fetch.calls, 'range=1mo'), 3);
    clock.t += HOUR;
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    assert.strictEqual(count(fetch.calls, 'range=1mo'), 6);
    controller.dispose();
  });

  it('switching the setting fetches history only when moving to 15D / 30D, and drops the figure for Total / 1D', async () => {
    const { controller, fetch, settings } = await seeded();
    await controller.refresh('manual');
    assert.strictEqual(count(fetch.calls, 'range=1mo'), 0);
    const win = () => controller.snapshot.window;
    assert.strictEqual(win(), undefined);

    await controller.setStatusBarDuration('30D');
    assert.strictEqual(settings.value.statusBarDuration, '30D');
    assert.strictEqual(win()?.pending, true, 'shown as loading at once');
    await controller.windowHistoryIdle();
    assert.strictEqual(count(fetch.calls, 'range=1mo'), 3);
    assert.ok(win()?.totals);

    await controller.setStatusBarDuration('15D'); // same cached closes
    await controller.windowHistoryIdle();
    assert.strictEqual(count(fetch.calls, 'range=1mo'), 3);
    assert.strictEqual(win()?.days, 15);
    assert.ok(win()?.totals);

    await controller.setStatusBarDuration('1D');
    await controller.setStatusBarDuration('Total');
    await controller.windowHistoryIdle();
    assert.strictEqual(count(fetch.calls, 'range=1mo'), 3);
    assert.strictEqual(win(), undefined);
    controller.dispose();
  });

  it('a history failure leaves "--" and is retried only after a delay', async () => {
    const routes: Routes = [
      ['range=1mo', { status: 500 }],
      ['/chart/RELIANCE.NS?range=1d', { body: fixture('yahoo/RELIANCE.NS.1d.json') }],
    ];
    const { store, controller, fetch, clock } = setup({ now: NOW, routes, settings: { statusBarDuration: '30D' } });
    await store.add(lot('RELIANCE', 'NSE', 10));
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    assert.strictEqual(count(fetch.calls, 'range=1mo'), 1);
    const s = controller.snapshot;
    assert.strictEqual(s.window?.pending, false);
    assert.strictEqual(s.window?.totals, undefined);
    assert.strictEqual(buildStatusBarModel(s).text, '$(graph) 30D --');
    assert.ok(s.totals, 'quotes are unaffected');

    clock.t += 2 * MIN;
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    assert.strictEqual(count(fetch.calls, 'range=1mo'), 1, 'not hammering a failing endpoint');
    clock.t += 4 * MIN;
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    assert.strictEqual(count(fetch.calls, 'range=1mo'), 2, 'retried after 5 minutes');
    controller.dispose();
  });

  it('retries a failed history on its own timer even when every market is closed', async () => {
    let fail = true;
    const routes: Routes = [
      ['range=1mo', () => (fail ? { status: 500 } : { body: fixture('yahoo/RELIANCE.NS.1mo.json') })],
      ['/chart/', { status: 500 }],
    ];
    const { store, controller, fetch, clock } = setup({ now: NOW, routes, settings: { statusBarDuration: '30D' } });
    const timers = new FakeTimers(clock);
    timers.install();
    try {
      await store.add(lot('RELIANCE', 'NSE', 1)); // NSE is closed at this hour, and its quote has no route: only the history is retried
      await controller.start();
      await controller.windowHistoryIdle();
      const before = count(fetch.calls, 'range=1mo');
      assert.ok(before >= 1);
      fail = false;
      await timers.advance(6 * MIN);
      assert.ok(count(fetch.calls, 'range=1mo') > before, 'the failed history was retried');
    } finally {
      timers.uninstall();
      controller.dispose();
    }
  });

  it('a second window that adopts shared quotes still fetches history itself and computes the figure', async () => {
    const storage = new MemoryQuoteCacheStorage();
    const holdings = [lot('RELIANCE', 'NSE', 10), lot('AAPL', 'US', 2)];
    const a = setup({ now: NOW, deps: { cache: new SharedQuoteCache(storage, () => NOW) } });
    for (const h of holdings) await a.store.add(h);
    await a.controller.start();
    a.controller.dispose();

    const later = NOW + 20_000;
    const b = setup({
      now: later,
      settings: { statusBarDuration: '30D' },
      holdings: a.store.list(),
      deps: { cache: new SharedQuoteCache(storage, () => later) },
    });
    assert.ok(b.controller.snapshot.totals, 'quotes adopted at construction');
    assert.strictEqual(b.controller.snapshot.window?.pending, true);
    await b.controller.start();
    await b.controller.windowHistoryIdle();
    assert.strictEqual(count(b.fetch.calls, 'range=1d'), 0, 'no quote requests');
    assert.strictEqual(count(b.fetch.calls, 'range=1mo'), 2, 'history fetched by this window');
    assert.ok(b.controller.snapshot.window?.totals);
    assert.match(buildStatusBarModel(b.controller.snapshot).text, /^\$\(graph\) 30D [+-]\d+\.\d{2}%$/);
    b.controller.dispose();
  });

  it('drops removed holdings from the figure and picks up added ones', async () => {
    const { store, controller, fetch } = await seeded({ settings: { statusBarDuration: '30D' } });
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    const btc = store.list().find((h) => h.symbol === 'BTC')!;
    await store.remove(btc.id);
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    assert.strictEqual(controller.snapshot.groups.length, 1);
    await store.add(lot('BTC', 'CRYPTO', 1));
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    assert.ok(controller.snapshot.groups[1].window?.totals);
    assert.strictEqual(count(fetch.calls, 'BTC-USD?range=1mo'), 1, 'the market service still has it cached');
    await store.add(lot('RELIANCE', 'BSE', 1));
    await controller.refresh('manual');
    await controller.windowHistoryIdle();
    assert.ok(count(fetch.calls, 'RELIANCE.BO?range=1mo') >= 1, 'a newly added holding gets its history');
    assert.strictEqual(controller.snapshot.window?.pending, false);
    controller.dispose();
  });
});
