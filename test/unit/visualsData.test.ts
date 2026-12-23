/** VisualsData on its own: an injected clock and a loader the test answers by hand. */
import * as assert from 'assert';
import { FakeTimers } from '../fakeTimers';
import { dailyHistory, datesEndingAt, hold, NOW, settle, snapshot } from '../visualsHelpers';
import { HISTORY_BUILDERS, HistoryVisualId, QUOTE_BUILDERS, QuoteVisualId } from '../../src/panel/visualModels';
import { HistoryLoader, historyWarnings, VisualsData, VisualsInput, VISUALS_REFRESH_MS, VISUALS_RETRY_MS } from '../../src/panel/visualsData';
import { ChartModel } from '../../src/panel/chartModel';
import { PanelView } from '../../src/panel/views';
import { DEFAULT_VISUALS, VisualId, VisualItem, VISUALS } from '../../src/panel/visuals';
import { DailyHistory } from '../../src/portfolio/controller';
import { Settings } from '../../src/settings';
import { PortfolioGroup, symbolKey } from '../../src/symbols';
import { ChartRange, HistorySpan, Holding } from '../../src/types';

const TCS = hold('TCS', 'NSE', 2, 100, undefined, 'tcs');
const AAPL = hold('AAPL', 'US', 1, 100, undefined, 'aapl');
const INFY = hold('INFY', 'NSE', 1, 100, undefined, 'infy');
const BTC = hold('BTC', 'CRYPTO', 1, 100, undefined, 'btc');

interface Load {
  group: PortfolioGroup;
  span: HistorySpan;
  isCurrent: () => boolean;
  /** Answers with a series for every holding given except the symbols listed as failed. */
  ok(holdings: Holding[], failed?: string[], extra?: Partial<DailyHistory>): Promise<void>;
  fail(e: Error): Promise<void>;
}

function rig(opts: { load?: HistoryLoader; onChange?: () => void } = {}) {
  const clock = { t: NOW };
  const loads: Load[] = [];
  let changes = 0;
  const load: HistoryLoader = (group, span, isCurrent) =>
    new Promise((resolve, reject) => {
      loads.push({
        group,
        span,
        isCurrent,
        async ok(holdings, failed = [], extra = {}) {
          const series = datesEndingAt('2026-10-27', span === '3mo' ? 92 : 31, group === 'crypto').map((date, i) => ({ date, close: 100 + ((i * 7) % 11) }));
          const bad = (h: Holding) => failed.includes(symbolKey(h));
          resolve({ ...dailyHistory(holdings, group, (h) => (bad(h) ? undefined : series), failed.map((k) => `${k}: HTTP 500`)), ...extra });
          await settle();
        },
        async fail(e) {
          reject(e);
          await settle();
        },
      });
    });
  const data = new VisualsData({ load: opts.load ?? load, onChange: () => (changes++, opts.onChange?.()), now: () => clock.t });
  const screen = { holdings: [TCS, AAPL] as Holding[], layout: ['stats'] as VisualId[], view: 'stocks' as PanelView, visible: true, price: 110, settings: {} as Partial<Settings>, manualRefreshes: 0 };
  const input = (): VisualsInput => ({
    snapshot: snapshot(screen.holdings, () => [screen.price, 100], screen.settings, { manualRefreshes: screen.manualRefreshes }),
    view: screen.view,
    layout: screen.layout,
    visible: screen.visible,
  });
  return {
    clock,
    loads,
    data,
    screen,
    changes: () => changes,
    /** Changes what is on screen and returns the item statuses, as the panel does on every update. */
    show(over: Partial<typeof screen> = {}): Record<string, string> {
      Object.assign(screen, over);
      const i = input();
      data.update(i);
      return Object.fromEntries(data.items(i).items.map((x) => [x.id, x.status]));
    },
    items: (): VisualItem[] => data.items(input()).items,
    errors: (): string[] => data.items(input()).errors,
    spans: () => loads.map((l) => `${l.group} ${l.span}`),
  };
}

/** Counts the runs of every builder while `body` runs. */
async function countBuilds(body: (counts: Record<string, number>) => Promise<void> | void): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const quote = { ...QUOTE_BUILDERS };
  const history = { ...HISTORY_BUILDERS };
  const count = (id: string) => (counts[id] = (counts[id] ?? 0) + 1);
  for (const id of Object.keys(quote) as QuoteVisualId[]) QUOTE_BUILDERS[id] = (...a) => (count(id), quote[id](...a));
  for (const id of Object.keys(history) as HistoryVisualId[]) HISTORY_BUILDERS[id] = (h) => (count(id), history[id](h));
  try {
    await body(counts);
  } finally {
    Object.assign(QUOTE_BUILDERS, quote);
    Object.assign(HISTORY_BUILDERS, history);
  }
  return counts;
}

describe('VisualsData loading', () => {
  it('asks for nothing without a history visual, a visible panel, a view with holdings', () => {
    const r = rig();
    assert.deepStrictEqual(r.show({ layout: [] }), {});
    r.show({ layout: ['donut', 'market', 'pl', 'profitPie', 'map'] });
    r.show({ layout: ['stats', 'calendar'], visible: false });
    r.show({ visible: true, view: 'heatmap' });
    r.show({ view: 'crypto' }); // no coins held
    r.show({ view: 'stocks', holdings: [] });
    assert.deepStrictEqual(r.loads, []);
  });

  it('loads the smallest span that serves the layout and shows the result', async () => {
    const r = rig();
    assert.deepStrictEqual(r.show({ layout: ['donut', 'stats'] }), { donut: 'ready', stats: 'loading' });
    await r.loads[0].ok([TCS, AAPL]);
    assert.strictEqual(r.changes(), 1);
    assert.deepStrictEqual(r.show(), { donut: 'ready', stats: 'ready' });
    assert.deepStrictEqual(r.show({ layout: ['stats', 'weekday'] }), { stats: 'ready', weekday: 'loading' });
    await r.loads[1].ok([TCS, AAPL]);
    assert.deepStrictEqual(r.show(), { stats: 'ready', weekday: 'ready' });
    r.show({ layout: ['stats'] }); // the longer series still serves
    assert.deepStrictEqual(r.spans(), ['stocks 1mo', 'stocks 3mo']);
  });

  it('does not start a second load while one that serves is running', () => {
    const r = rig();
    r.show({ layout: ['calendar'] });
    r.show({ price: 111 });
    r.show({ layout: ['calendar', 'stats'] });
    r.show({ layout: ['stats'] });
    assert.deepStrictEqual(r.spans(), ['stocks 3mo']);
    assert.ok(r.loads[0].isCurrent());
  });

  it('reloads after an hour, on a refresh, with the old data on screen meanwhile', async () => {
    const r = rig();
    r.show();
    await r.loads[0].ok([TCS, AAPL]);
    r.clock.t += VISUALS_REFRESH_MS - 1;
    r.show();
    assert.strictEqual(r.loads.length, 1);
    r.clock.t += 1;
    assert.deepStrictEqual(r.show(), { stats: 'ready' });
    r.show();
    assert.strictEqual(r.loads.length, 2);
    await r.loads[1].ok([TCS, AAPL]);
    r.show();
    assert.strictEqual(r.loads.length, 2);
  });

  it('retries a failed symbol after five minutes, not sooner, and keeps the series it had', async () => {
    const r = rig();
    r.show({ layout: ['spark'] });
    await r.loads[0].ok([TCS, AAPL]);
    r.clock.t += VISUALS_REFRESH_MS;
    r.show();
    await r.loads[1].ok([TCS, AAPL], ['NSE:TCS']);
    assert.deepStrictEqual(r.errors(), ['NSE:TCS: HTTP 500']);
    const spark = r.items()[0];
    assert.ok(spark.status === 'ready' && spark.data.kind === 'spark');
    assert.deepStrictEqual(Object.keys(spark.data.rows), ['tcs', 'aapl'], 'TCS keeps its line');
    r.clock.t += VISUALS_RETRY_MS - 1;
    r.show();
    assert.strictEqual(r.loads.length, 2);
    r.clock.t += 1;
    r.show();
    assert.strictEqual(r.loads.length, 3);
    await r.loads[2].ok([TCS, AAPL]);
    assert.deepStrictEqual(r.errors(), []);
    r.clock.t += VISUALS_RETRY_MS;
    r.show();
    assert.strictEqual(r.loads.length, 3);
  });

  it('a failed quarter leaves the month visuals on the month they had and does not pass it off as a quarter', async () => {
    const r = rig();
    r.show({ layout: ['daily'] });
    await r.loads[0].ok([TCS, AAPL]);
    r.show({ layout: ['daily', 'calendar', 'weekday'] });
    await r.loads[1].ok([TCS, AAPL], ['NSE:TCS', 'US:AAPL']);
    assert.deepStrictEqual(r.show(), { daily: 'ready', calendar: 'message', weekday: 'message' });
  });

  for (const [name, load] of [
    ['rejects', () => Promise.reject(new Error('boom'))],
    ['throws', () => { throw new Error('boom'); }],
  ] as Array<[string, HistoryLoader]>) {
    it(`a loader that ${name} gives messages, and is retried after five minutes`, async () => {
      let calls = 0;
      const r = rig({ load: (...a) => (calls++, load(...a)) });
      assert.deepStrictEqual(r.show({ layout: ['stats', 'daily', 'mix', 'spark', 'calendar', 'weekday'] }).daily, 'loading');
      await r.data.idle();
      assert.deepStrictEqual(r.show(), { stats: 'ready', daily: 'message', mix: 'message', spark: 'message', calendar: 'message', weekday: 'message' });
      assert.strictEqual(calls, 1);
      assert.strictEqual(r.changes(), 1);
      r.clock.t += VISUALS_RETRY_MS;
      r.show();
      assert.strictEqual(calls, 2);
    });
  }
});

describe('VisualsData retrying failures', () => {
  const FAILED = ['NSE:TCS'];
  const MIN = 60_000;

  /** A rig whose onChange updates it, as the panel does, on virtual time. */
  async function onScreen(body: (r: ReturnType<typeof rig>, timers: FakeTimers) => Promise<void>, over: Parameters<ReturnType<typeof rig>['show']>[0] = {}): Promise<void> {
    const r = rig({ onChange: () => void r.show() });
    const timers = new FakeTimers(r.clock);
    timers.install();
    try {
      r.show(over);
      await body(r, timers);
    } finally {
      timers.uninstall();
    }
  }

  it('one timer, armed by a failure only, tries again every five minutes until it works', () =>
    onScreen(async (r, timers) => {
      assert.strictEqual(timers.pending, 0, 'not while loading');
      await r.loads[0].ok([TCS, AAPL], FAILED);
      assert.deepStrictEqual([timers.pending, timers.nextIn], [1, VISUALS_RETRY_MS]);
      await timers.advance(VISUALS_RETRY_MS - 1);
      assert.strictEqual(r.loads.length, 1);
      await timers.advance(1);
      assert.deepStrictEqual([r.loads.length, timers.pending], [2, 0]);
      await r.loads[1].fail(new Error('offline')); // the whole load, not one symbol
      assert.deepStrictEqual([timers.pending, timers.nextIn], [1, VISUALS_RETRY_MS]);
      await timers.advance(VISUALS_RETRY_MS);
      await r.loads[2].ok([TCS, AAPL]);
      assert.deepStrictEqual([r.loads.length, timers.pending, r.errors()], [3, 0, []]);
      await timers.advance(24 * 60 * MIN);
      assert.strictEqual(r.loads.length, 3, 'good data is not reloaded on a timer');
      assert.ok(timers.delays.every((d) => d === VISUALS_RETRY_MS));
    }));

  /** Lets the load in flight fail for `failed` and returns how many minutes later the next one starts. */
  async function minutesToRetry(r: ReturnType<typeof rig>, timers: FakeTimers, failed: string[]): Promise<number> {
    const n = r.loads.length;
    await r.loads[n - 1].ok(r.screen.holdings, failed);
    assert.strictEqual(timers.pending, 1);
    let minutes = 0;
    for (; r.loads.length === n && minutes < 200; minutes++) await timers.advance(MIN);
    assert.strictEqual(r.loads.length, n + 1);
    return minutes;
  }

  it('waits 5, 10, 20 and 40 minutes, then an hour, while the same symbols fail; a success starts over', () =>
    onScreen(async (r, timers) => {
      const waits: number[] = [];
      for (let i = 0; i < 7; i++) waits.push(await minutesToRetry(r, timers, FAILED));
      assert.deepStrictEqual(waits, [5, 10, 20, 40, 60, 60, 60]);
      await r.loads[7].ok([TCS, AAPL]);
      assert.strictEqual(timers.pending, 0);
      await timers.advance(60 * MIN);
      r.show(); // the hourly reload
      assert.deepStrictEqual([await minutesToRetry(r, timers, FAILED), await minutesToRetry(r, timers, FAILED)], [5, 10]);
    }));

  it('starts over at 5 minutes when other symbols fail', () =>
    onScreen(async (r, timers) => {
      const waits: number[] = [];
      for (const failed of [['NSE:TCS'], ['NSE:TCS'], ['NSE:TCS', 'US:AAPL'], ['US:AAPL', 'NSE:TCS'], ['US:AAPL'], ['US:AAPL'], ['US:AAPL']]) waits.push(await minutesToRetry(r, timers, failed));
      assert.deepStrictEqual(waits, [5, 10, 5, 10, 5, 10, 20]);
    }));

  it('starts over when one of the failing holdings is removed', () =>
    onScreen(async (r, timers) => {
      const both = ['NSE:TCS', 'NSE:INFY'];
      for (let i = 0; i < 3; i++) await minutesToRetry(r, timers, both);
      await r.loads[3].ok([TCS, INFY, AAPL], both);
      assert.strictEqual(timers.nextIn, 40 * MIN);
      r.show({ holdings: [TCS, AAPL] });
      assert.strictEqual(timers.nextIn, 5 * MIN);
      await timers.advance(5 * MIN);
      assert.strictEqual(await minutesToRetry(r, timers, FAILED), 5);
    }, { holdings: [TCS, INFY, AAPL] }));

  it('a manual refresh retries at once at any point and leaves the pace of the others alone', () =>
    onScreen(async (r, timers) => {
      for (let i = 0; i < 3; i++) await minutesToRetry(r, timers, FAILED);
      await r.loads[3].ok([TCS, AAPL], FAILED);
      for (let i = 1; i <= 3; i++) {
        assert.strictEqual(timers.nextIn, 40 * MIN);
        await timers.advance(MIN);
        r.show({ manualRefreshes: i });
        assert.strictEqual(r.loads.length, 4 + i);
        await r.loads[3 + i].ok([TCS, AAPL], FAILED);
      }
      await timers.advance(40 * MIN);
      assert.strictEqual(r.loads.length, 8);
      assert.strictEqual(await minutesToRetry(r, timers, FAILED), 60);
    }));

  it('loads that are not retries leave the pace alone: view switches, layout changes, holdings added', () =>
    onScreen(async (r, timers) => {
      await r.loads[0].ok([TCS, AAPL], FAILED);
      const last = () => r.loads[r.loads.length - 1];
      for (let i = 0; i < 4; i++) {
        await timers.advance(5000);
        r.show({ view: 'crypto' });
        await last().ok([BTC]);
        r.show({ view: 'stocks' });
        await last().ok([TCS, AAPL], FAILED);
        assert.strictEqual(timers.nextIn, 5 * MIN);
      }
      r.show({ layout: ['stats', 'calendar'] });
      await last().ok([TCS, AAPL], FAILED);
      for (const symbol of ['A', 'B', 'C']) {
        r.show({ holdings: [...r.screen.holdings, hold(symbol, 'NSE')] });
        await last().ok(r.screen.holdings, FAILED);
      }
      assert.strictEqual(r.loads.length, 1 + 8 + 1 + 3);
      assert.strictEqual(timers.nextIn, 5 * MIN);
      await timers.advance(5 * MIN);
      assert.strictEqual(await minutesToRetry(r, timers, FAILED), 10);
    }, { holdings: [TCS, AAPL, BTC] }));

  it('another view in between does not start it over, closing the panel does', () =>
    onScreen(async (r, timers) => {
      for (let i = 0; i < 2; i++) await minutesToRetry(r, timers, FAILED);
      await r.loads[2].ok([TCS, AAPL, BTC], FAILED);
      assert.strictEqual(timers.nextIn, 20 * MIN);
      r.show({ view: 'crypto' });
      await r.loads[3].ok([BTC]);
      r.show({ view: 'stocks' });
      await r.loads[4].ok([TCS, AAPL], FAILED);
      assert.strictEqual(timers.nextIn, 20 * MIN);
      r.data.reset();
      r.show();
      assert.strictEqual(await minutesToRetry(r, timers, FAILED), 5);
    }, { holdings: [TCS, AAPL, BTC] }));

  it('updates meanwhile keep the one timer and its time', () =>
    onScreen(async (r, timers) => {
      await r.loads[0].ok([TCS, AAPL], FAILED);
      for (let i = 1; i <= 4; i++) {
        await timers.advance(MIN);
        r.show({ price: 100 + i });
        assert.deepStrictEqual([timers.pending, timers.nextIn], [1, VISUALS_RETRY_MS - i * MIN]);
      }
      await timers.advance(MIN);
      assert.strictEqual(r.loads.length, 2);
    }));

  it('a timer that fires early, or an onChange that never updates, does not loop', async () => {
    await onScreen(async (r, timers) => {
      await r.loads[0].ok([TCS, AAPL], FAILED);
      r.clock.t += VISUALS_RETRY_MS - 1; // the clock and the timer disagree by a millisecond
      r.show();
      assert.strictEqual(timers.nextIn, 1000);
      await timers.advance(1000);
      assert.strictEqual(r.loads.length, 2);
    });
    const r = rig();
    const timers = new FakeTimers(r.clock);
    timers.install();
    try {
      r.show();
      await r.loads[0].ok([TCS, AAPL], FAILED);
      r.show();
      await timers.advance(60 * MIN);
      assert.deepStrictEqual([r.changes(), r.loads.length, timers.pending], [2, 1, 0], 'asked once');
    } finally {
      timers.uninstall();
    }
  });

  for (const [name, leave] of [
    ['hiding the panel', (r) => r.show({ visible: false })],
    ['the Heatmap view', (r) => r.show({ view: 'heatmap' })],
    ['a view without holdings', (r) => r.show({ view: 'crypto' })],
    ['removing the history visuals', (r) => r.show({ layout: ['donut'] })],
    ['closing the panel', (r) => r.data.reset()],
    ['removing the failed holding', (r) => r.show({ holdings: [AAPL] })],
  ] as Array<[string, (r: ReturnType<typeof rig>) => unknown]>) {
    it(`${name} disarms it`, () =>
      onScreen(async (r, timers) => {
        await r.loads[0].ok([TCS, AAPL], FAILED);
        assert.strictEqual(timers.pending, 1);
        leave(r);
        assert.strictEqual(timers.pending, 0);
        await timers.advance(60 * MIN);
        assert.strictEqual(r.loads.length, 1);
      }));
  }

  it('coming back arms it for the time that is left, or retries at once when that has passed', () =>
    onScreen(async (r, timers) => {
      await r.loads[0].ok([TCS, AAPL], FAILED);
      r.show({ visible: false });
      await timers.advance(2 * MIN);
      r.show({ visible: true });
      assert.deepStrictEqual([r.loads.length, timers.nextIn], [1, 3 * MIN]);
      r.show({ visible: false });
      await timers.advance(10 * MIN);
      r.show({ visible: true });
      assert.deepStrictEqual([r.loads.length, timers.pending], [2, 0]);
    }));

  it('no timer without a history visual, nor for a missing exchange rate (the live one is used)', async () => {
    await onScreen(async (r, timers) => {
      r.show({ price: 111, manualRefreshes: 1 });
      assert.deepStrictEqual([r.loads.length, timers.delays], [0, []]);
    }, { layout: ['donut', 'pl', 'map'] });
    await onScreen(async (r, timers) => {
      await r.loads[0].ok([TCS, AAPL], [], { usdInr: undefined, errors: ['USDINR: HTTP 500'] });
      await timers.advance(10 * MIN);
      assert.deepStrictEqual([r.loads.length, timers.delays], [1, []]);
    });
  });

  it('a manual refresh retries failures at once, once each', () =>
    onScreen(async (r, timers) => {
      await r.loads[0].ok([TCS, AAPL], FAILED);
      r.show({ price: 111 });
      assert.strictEqual(r.loads.length, 1, 'any other refresh waits');
      r.show({ manualRefreshes: 1 });
      r.show({ price: 112 });
      assert.strictEqual(r.loads.length, 2);
      await r.loads[1].ok([TCS, AAPL], FAILED);
      r.show({ price: 113 });
      assert.deepStrictEqual([r.loads.length, timers.nextIn], [2, VISUALS_RETRY_MS]);
      r.show({ manualRefreshes: 2 });
      await r.loads[2].ok([TCS, AAPL]);
      r.show({ manualRefreshes: 3 });
      r.show({ manualRefreshes: 4 });
      assert.strictEqual(r.loads.length, 3, 'good data stays');
    }));

  it('a manual refresh while a load runs lets it finish, and retries if it fails', () =>
    onScreen(async (r) => {
      r.show({ manualRefreshes: 1 });
      assert.deepStrictEqual([r.loads.length, r.loads[0].isCurrent()], [1, true]);
      await r.loads[0].ok([TCS, AAPL], FAILED);
      assert.strictEqual(r.loads.length, 2);
      await r.loads[1].ok([TCS, AAPL], FAILED);
      assert.strictEqual(r.loads.length, 2);
    }));
});

describe('VisualsData dropping and superseding', () => {
  it('drops the data with the last history visual, and ignores a load still running', async () => {
    const r = rig();
    r.show();
    await r.loads[0].ok([TCS, AAPL]);
    r.clock.t += VISUALS_REFRESH_MS;
    r.show(); // reloading
    assert.deepStrictEqual(r.show({ layout: ['donut'] }), { donut: 'ready' });
    assert.strictEqual(r.loads[1].isCurrent(), false);
    await r.loads[1].ok([TCS, AAPL]);
    assert.strictEqual(r.changes(), 1, 'the late answer changes nothing');
    assert.deepStrictEqual(r.show({ layout: ['stats'] }), { stats: 'loading' }, 'and is not kept');
    assert.strictEqual(r.loads.length, 3);
  });

  it('hiding the panel or opening the heatmap stops a load but keeps the data in hand', async () => {
    for (const [away, back] of [
      [{ visible: false }, { visible: true }],
      [{ view: 'heatmap' }, { view: 'stocks' }],
    ] as Array<[{ visible?: boolean; view?: PanelView }, { visible?: boolean; view?: PanelView }]>) {
      const r = rig();
      r.show();
      assert.deepStrictEqual(r.show(away), {});
      assert.strictEqual(r.loads[0].isCurrent(), false);
      await r.loads[0].ok([TCS, AAPL]);
      assert.strictEqual(r.changes(), 0);
      assert.deepStrictEqual(r.show(back), { stats: 'loading' });
      await r.loads[1].ok([TCS, AAPL]);
      r.show(away);
      assert.deepStrictEqual(r.show(back), { stats: 'ready' });
      assert.strictEqual(r.loads.length, 2);
    }
  });

  it('a view switch mid-load shows the new view, whichever answer comes first', async () => {
    const r = rig();
    r.show({ holdings: [TCS, BTC], layout: ['mix'] });
    r.show({ view: 'crypto' });
    assert.deepStrictEqual(r.spans(), ['stocks 1mo', 'crypto 1mo']);
    await r.loads[1].ok([TCS, BTC]);
    await r.loads[0].ok([TCS, BTC]);
    assert.strictEqual(r.changes(), 1);
    const [mix] = r.items();
    assert.ok(mix.status === 'ready' && mix.data.kind === 'stack');
    assert.deepStrictEqual(mix.data.layers.map((l) => l.label), ['BTC']);
  });

  it('data of the other view is never shown', async () => {
    const r = rig();
    r.show({ holdings: [TCS, BTC] });
    await r.loads[0].ok([TCS, BTC]);
    assert.deepStrictEqual(r.show({ view: 'crypto' }), { stats: 'loading' });
  });

  it('fast toggling leaves only the last load current', async () => {
    const r = rig();
    for (let i = 0; i < 5; i++) {
      r.show({ layout: ['calendar'] });
      r.show({ layout: [] });
    }
    r.show({ layout: ['calendar'] });
    assert.deepStrictEqual(r.loads.map((l) => l.isCurrent()), [false, false, false, false, false, true]);
    for (const l of r.loads) await l.ok([TCS, AAPL]);
    assert.strictEqual(r.changes(), 1);
    assert.deepStrictEqual(r.show(), { calendar: 'ready' });
  });

  it('a quarter visual added and removed again while its load runs: the load is disowned', async () => {
    const r = rig();
    r.show();
    await r.loads[0].ok([TCS, AAPL]);
    r.show({ layout: ['stats', 'calendar'] });
    assert.deepStrictEqual(r.show({ layout: ['stats'] }), { stats: 'ready' });
    assert.strictEqual(r.loads[1].isCurrent(), false);
    assert.strictEqual(r.loads.length, 2);
  });

  it('a holding added mid-load starts a load for the longer list', async () => {
    const r = rig();
    r.show({ layout: ['mix'] });
    assert.deepStrictEqual(r.show({ holdings: [TCS, AAPL, INFY] }), { mix: 'loading' });
    assert.deepStrictEqual(r.loads.map((l) => l.isCurrent()), [false, true]);
    await r.loads[0].ok([TCS, AAPL]);
    assert.deepStrictEqual(r.show(), { mix: 'loading' });
    await r.loads[1].ok([TCS, AAPL, INFY]);
    const [mix] = r.items();
    assert.ok(mix.status === 'ready' && mix.data.kind === 'stack');
    assert.strictEqual(mix.data.layers.length, 3);
  });

  it('a holding removed mid-load: its symbol is not asked for any more', async () => {
    const r = rig();
    r.show({ layout: ['mix'] });
    r.show({ holdings: [TCS] });
    assert.deepStrictEqual(r.loads.map((l) => l.isCurrent()), [false, true]);
    await r.loads[1].ok([TCS]);
    assert.deepStrictEqual(r.show(), { mix: 'ready' });
  });

  it('a holding added and removed again while its load runs goes back to the data in hand', async () => {
    const r = rig();
    r.show();
    await r.loads[0].ok([TCS, AAPL]);
    r.show({ holdings: [TCS, AAPL, INFY] });
    assert.deepStrictEqual(r.show({ holdings: [TCS, AAPL] }), { stats: 'ready' });
    assert.strictEqual(r.loads[1].isCurrent(), false);
    assert.strictEqual(r.loads.length, 2);
  });

  it('a symbol the load left out (removed just before it) is loaded if it is held after all', async () => {
    const r = rig();
    r.show({ layout: ['mix'] });
    await r.loads[0].ok([AAPL]); // neither closes nor an error for TCS
    r.show({ holdings: [AAPL] });
    assert.strictEqual(r.loads.length, 1, 'nothing is missing while it is gone');
    assert.deepStrictEqual(r.show({ holdings: [TCS, AAPL] }), { mix: 'loading' });
    assert.strictEqual(r.loads.length, 2);
    await r.loads[1].ok([TCS, AAPL]);
    const [mix] = r.items();
    assert.ok(mix.status === 'ready' && mix.data.kind === 'stack');
    assert.deepStrictEqual(mix.data.layers.map((l) => l.label).sort(), ['AAPL', 'TCS']);
    assert.strictEqual(r.loads.length, 2);
  });

  it('a snapshot that still lists a removed holding does not load over and over', async () => {
    const r = rig();
    const stale: VisualsInput = { snapshot: snapshot([TCS, AAPL], () => [110, 100]), view: 'stocks', layout: ['mix'], visible: true };
    r.data.update(stale);
    await r.loads[0].ok([AAPL]);
    for (let i = 0; i < 3; i++) r.data.update(stale);
    assert.strictEqual(r.loads.length, 1);
    assert.strictEqual(r.data.items(stale).items[0].status, 'ready', 'and what there is is shown');
    r.data.update({ ...stale, snapshot: snapshot([TCS, AAPL], () => [110, 100]) }); // a new one says it is held
    assert.strictEqual(r.loads.length, 2);
  });

  it('another lot of a symbol, or a removed holding, needs no load', async () => {
    const r = rig();
    r.show();
    await r.loads[0].ok([TCS, AAPL]);
    assert.deepStrictEqual(r.show({ holdings: [TCS, AAPL, hold('AAPL', 'US', 9)] }), { stats: 'ready' });
    assert.deepStrictEqual(r.show({ holdings: [AAPL] }), { stats: 'ready' });
    assert.strictEqual(r.loads.length, 1);
  });

  it('reset forgets everything', async () => {
    const r = rig();
    r.show();
    r.data.reset();
    assert.strictEqual(r.loads[0].isCurrent(), false);
    await r.data.idle();
  });
});

describe('VisualsData computing', () => {
  const ALL = VISUALS.map((v) => v.id);

  it('never runs the builder of a visual that is not in the layout', async () => {
    for (const layout of [[], ['donut'], ['stats'], ['map', 'weekday'], ['donut', 'pl', 'stats', 'spark'], [...DEFAULT_VISUALS]] as VisualId[][]) {
      const counts = await countBuilds(async () => {
        const r = rig();
        r.show({ layout });
        if (r.loads[0]) await r.loads[0].ok([TCS, AAPL]);
        r.show();
        r.show({ price: 120 });
      });
      assert.deepStrictEqual(Object.keys(counts).sort(), [...layout].sort());
    }
  });

  it('builds nothing at all for a hidden panel, the heatmap or an empty view', async () => {
    const r = rig();
    r.show({ layout: ALL });
    await r.loads[0].ok([TCS, AAPL]);
    const counts = await countBuilds(() => {
      r.show({ visible: false });
      r.show({ visible: true, view: 'heatmap' });
      r.show({ view: 'crypto' });
    });
    assert.deepStrictEqual(counts, {});
  });

  it('history models: once per load, and again only for another currency, hidden amounts or other holdings', async () => {
    const r = rig();
    r.show({ layout: ['pl', 'daily', 'calendar'] });
    await r.loads[0].ok([TCS, AAPL]);
    await countBuilds(async (n) => {
      const since = () => {
        const seen = [n.pl ?? 0, n.daily ?? 0, n.calendar ?? 0];
        for (const k of Object.keys(n)) delete n[k];
        return seen;
      };
      r.show();
      assert.deepStrictEqual(since(), [1, 1, 1]);
      for (const price of [111, 112, 113]) r.show({ price });
      assert.deepStrictEqual(since(), [3, 0, 0], 'quote refreshes');
      r.show({ settings: { baseCurrency: 'USD' } });
      assert.deepStrictEqual(since(), [1, 1, 1], 'currency');
      r.show({ settings: { baseCurrency: 'USD', hideAmounts: true } });
      assert.deepStrictEqual(since(), [1, 1, 1], 'hidden amounts');
      r.show({ holdings: [TCS, { ...AAPL, quantity: 5 }] });
      assert.deepStrictEqual(since(), [1, 1, 1], 'an edited holding');
      r.show({ layout: ['pl', 'daily', 'calendar', 'mix'] });
      assert.deepStrictEqual([n.mix, ...since()], [1, 1, 0, 0], 'an added visual computes only itself');
      r.clock.t += VISUALS_REFRESH_MS;
      r.show();
      assert.deepStrictEqual(since(), [1, 0, 0], 'reloading');
      await r.loads[1].ok([TCS, AAPL]);
      r.show();
      assert.deepStrictEqual(since(), [1, 1, 1], 'a new load');
    });
  });

  it('the mix takes new colours from the quotes without being computed again', async () => {
    const r = rig();
    const holdings = Array.from({ length: 7 }, (_, i) => hold(`S${i + 1}`, 'NSE', i === 0 ? 1 : 10, 100, undefined, `s${i + 1}`));
    r.show({ holdings, layout: ['mix'] });
    await r.loads[0].ok(holdings);
    const counts = await countBuilds(() => {
      const colors = () => {
        const [mix] = r.items();
        assert.ok(mix.status === 'ready' && mix.data.kind === 'stack');
        return mix.data.layers.map((l) => `${l.label} ${l.color}`).join();
      };
      assert.strictEqual(colors(), 'S2 0,S3 1,S4 2,S5 3,S6 4,S7 5,Other -1');
      // S2 has no quote, so S1 is among the view's six largest holdings instead; its colour is not used in the mix.
      const priced = snapshot(holdings, (h) => (h.symbol === 'S2' ? undefined : [110, 100]));
      const [mix] = r.data.items({ snapshot: priced, view: 'stocks', layout: ['mix'], visible: true }).items;
      assert.ok(mix.status === 'ready' && mix.data.kind === 'stack');
      assert.strictEqual(mix.data.layers.map((l) => `${l.label} ${l.color}`).join(), 'S2 0,S3 1,S4 2,S5 3,S6 4,S7 5,Other -1');
      const swapped = snapshot(holdings, (h) => (h.symbol === 'S7' ? undefined : [110, 100]));
      const [other] = r.data.items({ snapshot: swapped, view: 'stocks', layout: ['mix'], visible: true }).items;
      assert.ok(other.status === 'ready' && other.data.kind === 'stack');
      assert.strictEqual(other.data.layers.map((l) => `${l.label} ${l.color}`).join(), 'S2 1,S3 2,S4 3,S5 4,S6 5,S7 0,Other -1');
    });
    assert.deepStrictEqual(counts, { mix: 1 });
  });

  it('month figures are the same on 1mo and 3mo data', async () => {
    const month: VisualId[] = ['stats', 'daily', 'mix', 'spark'];
    const items = async (layout: VisualId[], back: number) => {
      const r = rig();
      r.show({ layout });
      const series = datesEndingAt('2026-10-27', back).map((date, i, all) => ({ date, close: 100 + (((all.length - i) * 7) % 11) }));
      await r.loads[0].ok([TCS, AAPL], [], { closes: new Map([TCS, AAPL].map((h) => [symbolKey(h), series])) });
      return JSON.stringify(r.items().filter((i) => month.includes(i.id)));
    };
    assert.strictEqual(await items(month, 31), await items([...month, 'calendar'], 92)); // '1mo' from 27 Sep on
  });

  it('uses the live rate when the load brought none', async () => {
    const r = rig();
    r.show({ holdings: [AAPL], layout: ['daily'] });
    await r.loads[0].ok([AAPL], [], { usdInr: undefined, errors: ['USDINR: HTTP 500'] });
    const [daily] = r.items();
    assert.ok(daily.status === 'ready');
    assert.deepStrictEqual(r.errors(), [], 'the snapshot has its own USDINR warning');
  });
});

describe('visuals history warnings', () => {
  it('a failure is no longer reported once its holding is gone', async () => {
    const r = rig();
    r.show();
    await r.loads[0].ok([TCS, AAPL], ['NSE:TCS']);
    assert.deepStrictEqual(r.errors(), ['NSE:TCS: HTTP 500']);
    r.show({ holdings: [AAPL] });
    assert.deepStrictEqual(r.errors(), []);
  });

  it('names only what the chart on screen does not name itself', () => {
    const errors = ['NSE:TCS: HTTP 500', 'US:AAPL: HTTP 429'];
    const chart = (range: ChartRange, failed: string[]) => ({ range, errors: failed }) as ChartModel;
    const both = ['Price history unavailable for the visuals (NSE:TCS: HTTP 500; US:AAPL: HTTP 429).'];
    assert.deepStrictEqual(historyWarnings([], '30D', chart('30D', [])), []);
    assert.deepStrictEqual(historyWarnings(errors, '1D', chart('1D', ['NSE:TCS: HTTP 500'])), both, 'the 1D chart uses other data');
    assert.deepStrictEqual(historyWarnings(errors, '30D'), [], 'the chart is loading and will tell');
    assert.deepStrictEqual(historyWarnings(errors, '30D', chart('30D', [])), both);
    assert.deepStrictEqual(historyWarnings(errors, '15D', chart('15D', ['NSE:TCS: HTTP 404'])), ['Price history unavailable for the visuals (US:AAPL: HTTP 429).']);
    assert.deepStrictEqual(historyWarnings(errors, '30D', chart('30D', errors)), []);
  });

  it('names at most five failures', () => {
    const errors = (n: number) => Array.from({ length: n }, (_, i) => `NSE:S${i + 1}: HTTP 500`);
    const named = 'NSE:S1: HTTP 500; NSE:S2: HTTP 500; NSE:S3: HTTP 500; NSE:S4: HTTP 500; NSE:S5: HTTP 500';
    assert.deepStrictEqual(historyWarnings(errors(5), '1D'), [`Price history unavailable for the visuals (${named}).`]);
    assert.deepStrictEqual(historyWarnings(errors(6), '1D'), [`Price history unavailable for the visuals (${named} and 1 more).`]);
    assert.deepStrictEqual(historyWarnings(errors(40), '1D'), [`Price history unavailable for the visuals (${named} and 35 more).`]);
  });
});

