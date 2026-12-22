/** THE KEY REQUIREMENT, counted in requests: the visuals added decide what is fetched, and nothing else does. */
import * as assert from 'assert';
import { panelHarness } from '../panelHarness';
import { fakeYahoo, hold, settle, utc } from '../visualsHelpers';
import { QUOTE_BUILDERS } from '../../src/panel/visualModels';
import { VisualId } from '../../src/panel/visuals';
import { Holding } from '../../src/types';

const STOCKS: Holding[] = [hold('RELIANCE', 'NSE'), hold('TCS', 'NSE'), hold('INFY', 'NSE'), hold('AAPL', 'US'), hold('MSFT', 'US'), hold('NVDA', 'US')];
const BTC = hold('BTC', 'CRYPTO');
const BOTH = [...STOCKS, BTC];
const QUOTES_ONLY: VisualId[] = ['donut', 'market', 'pl', 'profitPie', 'map'];
const MONTH: VisualId[] = ['stats', 'daily', 'mix', 'spark'];
const QUARTER: VisualId[] = ['calendar', 'weekday'];
const ALL: VisualId[] = [...QUOTES_ONLY, ...MONTH, ...QUARTER];

const history = (h: { yahoo: ReturnType<typeof fakeYahoo> }) => [h.yahoo.count('1mo'), h.yahoo.count('3mo')];

async function run<T>(h: ReturnType<typeof panelHarness>, body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } finally {
    h.dispose();
  }
}

describe('visuals: what gets requested', () => {
  describe('with no history visual, history is exactly what the chart and status bar ask for', () => {
    for (const [name, visuals] of [['an empty layout', []], ['only quote-based visuals', QUOTES_ONLY]] as const) {
      it(`${name}, chart on 1D: no daily history at all`, async () => {
        const h = panelHarness({ holdings: BOTH, visuals: [...visuals], range: '1D' });
        await run(h, async () => {
          await h.open();
          h.yahoo.clock.t += 2 * 3600_000;
          await h.refresh();
          assert.deepStrictEqual(history(h), [0, 0]);
        });
      });

      it(`${name}, chart on 30D: the chart's one '1mo' request per stock and nothing else`, async () => {
        const h = panelHarness({ holdings: BOTH, visuals: [...visuals] });
        await run(h, async () => {
          await h.open();
          await h.refresh();
          assert.deepStrictEqual(history(h), [STOCKS.length, 0]);
          assert.strictEqual(h.yahoo.count('1mo', 'BTC-USD'), 0, 'not the view on screen');
        });
      });
    }

    it('an empty layout posts no items and builds none', async () => {
      const h = panelHarness({ holdings: BOTH, visuals: [] });
      await run(h, async () => {
        await h.open();
        assert.deepStrictEqual(h.model.visuals.layout, []);
        assert.deepStrictEqual(h.model.visuals.items, []);
        assert.strictEqual(h.model.visuals.catalogue.length, 11);
      });
    });
  });

  it('month visuals: one 1mo request per symbol of the view, never 3mo', async () => {
    const h = panelHarness({ holdings: BOTH, visuals: MONTH, range: '1D' });
    await run(h, async () => {
      await h.open();
      assert.deepStrictEqual(history(h), [STOCKS.length, 0]);
      assert.deepStrictEqual(h.statuses(), { stats: 'ready', daily: 'ready', mix: 'ready', spark: 'ready' });
      h.yahoo.clock.t += 60_000;
      await h.refresh();
      assert.deepStrictEqual(history(h), [STOCKS.length, 0], 'reused across quote refreshes');
    });
  });

  for (const range of ['1D', '15D', '30D'] as const) {
    it(`a quarter visual with the chart on ${range}: one 3mo request per symbol, never 1mo`, async () => {
      const h = panelHarness({ holdings: BOTH, visuals: ALL, range });
      await run(h, async () => {
        await h.open();
        assert.deepStrictEqual(history(h), [0, STOCKS.length]);
        assert.ok(Object.values(h.statuses()).every((s) => s === 'ready'));
        await h.send({ type: 'setRange', range: '30D' });
        await h.send({ type: 'setRange', range: '15D' });
        assert.deepStrictEqual(history(h), [0, STOCKS.length]);
      });
    });
  }

  it('the status bar 30D history shares the 3mo series of the view, also when it reloads an hour later', async () => {
    const h = panelHarness({ holdings: BOTH, visuals: ['calendar'], settings: { statusBarDuration: '30D' } });
    await run(h, async () => {
      h.panel.show(); // open before the first quotes, as on a slow start
      await h.send({ type: 'ready' });
      await h.refresh();
      assert.deepStrictEqual([h.yahoo.count('3mo'), h.yahoo.count('1mo', 'BTC-USD'), h.yahoo.count('1mo')], [STOCKS.length, 1, 1]);
      h.yahoo.clock.t += 61 * 60_000;
      await h.refresh();
      assert.deepStrictEqual([h.yahoo.count('3mo'), h.yahoo.count('1mo', 'BTC-USD'), h.yahoo.count('1mo')], [2 * STOCKS.length, 2, 2]);
    });
  });

  it('two lots of one symbol are requested once', async () => {
    const lots = [hold('AAPL', 'US', 1), hold('AAPL', 'US', 2), hold('AAPL', 'US', 3, 90)];
    const h = panelHarness({ holdings: lots, visuals: ['calendar'], range: '1D' });
    await run(h, async () => {
      await h.open();
      assert.deepStrictEqual(history(h), [0, 1]);
    });
  });

  it('a hidden panel fetches nothing until it is shown again', async () => {
    const h = panelHarness({ holdings: BOTH, visuals: [], range: '1D' });
    await run(h, async () => {
      await h.open();
      await h.setVisible(false);
      await h.panel.setVisuals(ALL);
      h.yahoo.clock.t += 2 * 3600_000;
      await h.refresh();
      assert.deepStrictEqual(history(h), [0, 0]);
      await h.setVisible(true);
      assert.deepStrictEqual(history(h), [0, STOCKS.length]);
      await h.setVisible(false);
      await h.setVisible(true);
      assert.deepStrictEqual(history(h), [0, STOCKS.length], 'data in hand is kept while hidden');
    });
  });

  it('a closed panel fetches nothing', async () => {
    const h = panelHarness({ holdings: BOTH, visuals: [], range: '1D' });
    await run(h, async () => {
      await h.refresh();
      await h.panel.setVisuals(ALL);
      await h.panel.setView('crypto');
      await h.panel.setView('stocks');
      await settle();
      assert.deepStrictEqual(history(h), [0, 0]);
      await h.open();
      await h.close();
      h.yahoo.clock.t += 2 * 3600_000;
      await h.refresh();
      await h.panel.setVisuals(['stats']);
      assert.deepStrictEqual(history(h), [0, STOCKS.length], 'only what was asked for while it was open');
    });
  });

  it('the Heatmap view and a view with no holdings fetch nothing', async () => {
    const h = panelHarness({ holdings: STOCKS, visuals: [], range: '1D' });
    await run(h, async () => {
      await h.open();
      await h.send({ type: 'setView', view: 'heatmap' });
      await h.send({ type: 'setVisuals', visuals: ALL });
      await h.refresh();
      assert.deepStrictEqual(history(h), [0, 0]);
      assert.deepStrictEqual(h.model.visuals.items, []);
      await h.send({ type: 'setView', view: 'crypto' }); // no crypto holdings
      await h.refresh();
      assert.deepStrictEqual(history(h), [0, 0]);
      assert.deepStrictEqual(h.model.visuals.items, []);
      assert.deepStrictEqual(h.model.visuals.layout, ALL);
    });
  });

  it('only the view on screen is loaded, and switching back does not request again', async () => {
    const h = panelHarness({ holdings: BOTH, visuals: ['stats'], range: '1D' });
    await run(h, async () => {
      await h.open();
      assert.strictEqual(h.yahoo.count('1mo', 'BTC-USD'), 0);
      await h.send({ type: 'setView', view: 'crypto' });
      assert.deepStrictEqual(history(h), [STOCKS.length + 1, 0]);
      await h.send({ type: 'setView', view: 'stocks' });
      assert.deepStrictEqual(history(h), [STOCKS.length + 1, 0], 'served by the market cache');
      assert.deepStrictEqual(h.statuses(), { stats: 'ready' });
    });
  });

  it('removing a quarter visual requests nothing; removing the last history visual stops all history', async () => {
    const h = panelHarness({ holdings: BOTH, visuals: ALL, range: '1D' });
    await run(h, async () => {
      await h.open();
      await h.send({ type: 'setVisuals', visuals: MONTH });
      await h.send({ type: 'setRange', range: '30D' });
      await h.refresh();
      assert.deepStrictEqual(history(h), [0, STOCKS.length], 'the 3mo data in hand serves the month visuals and the chart');
      assert.deepStrictEqual(h.statuses(), { stats: 'ready', daily: 'ready', mix: 'ready', spark: 'ready' });
      await h.send({ type: 'setRange', range: '1D' });
      await h.send({ type: 'setVisuals', visuals: QUOTES_ONLY });
      h.yahoo.clock.t += 2 * 3600_000;
      await h.refresh();
      assert.deepStrictEqual(history(h), [0, STOCKS.length]);
    });
  });

  it('growing from month to quarter keeps the month visuals on screen while the quarter loads', async () => {
    const h = panelHarness({ holdings: STOCKS, visuals: ['stats', 'daily'], range: '1D' });
    await run(h, async () => {
      await h.open();
      h.yahoo.holdHistory = true;
      await h.send({ type: 'setVisuals', visuals: ['stats', 'daily', 'calendar'] });
      assert.deepStrictEqual(h.statuses(), { stats: 'ready', daily: 'ready', calendar: 'loading' });
      await h.yahoo.release();
      assert.deepStrictEqual(h.statuses(), { stats: 'ready', daily: 'ready', calendar: 'ready' });
      assert.deepStrictEqual(history(h), [STOCKS.length, STOCKS.length]);
    });
  });

  for (const [name, leave] of [
    ['removing the visual', (h: ReturnType<typeof panelHarness>) => h.send({ type: 'setVisuals', visuals: [] })],
    ['hiding the panel', (h: ReturnType<typeof panelHarness>) => h.setVisible(false)],
    ['closing the panel', (h: ReturnType<typeof panelHarness>) => h.close()],
    ['the Heatmap view', (h: ReturnType<typeof panelHarness>) => h.send({ type: 'setView', view: 'heatmap' })],
  ] as const) {
    it(`${name} mid-load skips the requests not yet made (4 were in flight)`, async () => {
      const h = panelHarness({ holdings: STOCKS, visuals: ['calendar'], range: '1D' });
      await run(h, async () => {
        h.yahoo.holdHistory = true;
        await h.open();
        assert.strictEqual(h.yahoo.count('3mo'), 4, 'at most 4 at a time');
        await leave(h);
        await h.yahoo.release();
        assert.deepStrictEqual(history(h), [0, 4]);
      });
    });
  }

  it('toggling a visual quickly while it loads requests each symbol once', async () => {
    const h = panelHarness({ holdings: STOCKS, visuals: [], range: '1D' });
    await run(h, async () => {
      h.yahoo.holdHistory = true;
      await h.open();
      for (let i = 0; i < 3; i++) {
        await h.send({ type: 'setVisuals', visuals: ['calendar'] });
        await h.send({ type: 'setVisuals', visuals: [] });
      }
      await h.send({ type: 'setVisuals', visuals: ['calendar'] });
      await h.yahoo.release();
      assert.deepStrictEqual(history(h), [0, STOCKS.length]);
      assert.deepStrictEqual(h.statuses(), { calendar: 'ready' });
    });
  });

  it('a view switch mid-load shows the new view only', async () => {
    const h = panelHarness({ holdings: BOTH, visuals: ['mix'], range: '1D' });
    await run(h, async () => {
      h.yahoo.holdHistory = true;
      await h.open();
      await h.send({ type: 'setView', view: 'crypto' });
      await h.yahoo.release();
      const mix = h.model.visuals.items[0];
      assert.ok(mix.status === 'ready' && mix.data.kind === 'stack');
      assert.deepStrictEqual(mix.data.layers.map((l) => l.label), ['BTC']);
      assert.deepStrictEqual(history(h), [5, 0], '4 stocks were already in flight, then BTC');
    });
  });
});

describe('visuals: failed history', () => {
  /** Saturday noon UTC: no market is open, so nothing else wakes the panel. */
  const SATURDAY = utc('2026-10-24T12:00:00');
  const MIN = 60_000;
  const harness = (over: Partial<Parameters<typeof panelHarness>[0]> = {}) => {
    const yahoo = fakeYahoo();
    yahoo.clock.t = SATURDAY;
    return panelHarness({ holdings: STOCKS, visuals: ['stats', 'calendar'], range: '1D', yahoo, fakeTimers: true, ...over });
  };
  const tcsFails = (h: ReturnType<typeof panelHarness>) => (h.yahoo.fail = (url) => /TCS.NS\?range=(1|3)mo/.test(url));
  const warned = (h: ReturnType<typeof panelHarness>) => h.model.warnings.some((w) => w.includes('visuals'));

  it('is retried by itself while the markets are closed, asking only for what failed', async () => {
    const h = harness();
    await run(h, async () => {
      tcsFails(h);
      await h.open();
      assert.deepStrictEqual([h.yahoo.count('3mo'), warned(h)], [STOCKS.length, true]);
      const quotes = () => h.yahoo.calls.length - h.yahoo.count('3mo');
      const before = quotes();
      await h.timers.advance(4 * MIN);
      assert.strictEqual(h.yahoo.count('3mo'), STOCKS.length);
      await h.timers.advance(MIN);
      assert.deepStrictEqual([h.yahoo.count('3mo'), h.yahoo.count('3mo', 'TCS.NS')], [STOCKS.length + 1, 2]);
      h.yahoo.fail = () => false;
      await h.timers.advance(5 * MIN);
      assert.deepStrictEqual([h.yahoo.count('3mo', 'TCS.NS'), warned(h)], [3, false]);
      await h.timers.advance(40 * MIN);
      assert.deepStrictEqual([h.yahoo.count('3mo'), h.yahoo.count('1mo'), quotes()], [STOCKS.length + 2, 0, before], 'and that was all');
    });
  });

  for (const [name, leave] of [
    ['hidden', (h) => h.setVisible(false)],
    ['closed', (h) => h.close()],
    ['on the Heatmap', (h) => h.send({ type: 'setView', view: 'heatmap' })],
    ['without history visuals', (h) => h.send({ type: 'setVisuals', visuals: QUOTES_ONLY })],
  ] as Array<[string, (h: ReturnType<typeof panelHarness>) => Promise<void>]>) {
    it(`is not retried while the panel is ${name}`, async () => {
      const h = harness();
      await run(h, async () => {
        tcsFails(h);
        await h.open();
        await leave(h);
        await h.timers.advance(30 * MIN);
        assert.strictEqual(h.yahoo.count('3mo'), STOCKS.length);
      });
    });
  }

  it('is retried at once by a manual refresh, once, and good data is not', async () => {
    const h = harness();
    await run(h, async () => {
      tcsFails(h);
      await h.open();
      await h.refresh();
      assert.deepStrictEqual([h.yahoo.count('3mo'), h.yahoo.count('3mo', 'TCS.NS')], [STOCKS.length + 1, 2]);
      await h.controller.refresh('timer');
      await h.controller.refresh('focus');
      await settle();
      assert.strictEqual(h.yahoo.count('3mo'), STOCKS.length + 1);
      h.yahoo.fail = () => false;
      await h.refresh();
      assert.strictEqual(warned(h), false);
      await h.refresh();
      await h.refresh();
      assert.deepStrictEqual([h.yahoo.count('3mo'), h.yahoo.count('3mo', 'TCS.NS')], [STOCKS.length + 2, 3]);
    });
  });

  it('a manual refresh asks for no history when no visual needs any', async () => {
    const h = harness({ visuals: QUOTES_ONLY });
    await run(h, async () => {
      h.yahoo.fail = (url) => /range=(1|3)mo/.test(url);
      await h.open();
      await h.refresh();
      await h.timers.advance(30 * MIN);
      assert.deepStrictEqual(history(h), [0, 0]);
    });
  });
});

describe('visuals: panel wiring', () => {
  it('the chart asks for three months itself while a quarter visual is up', async () => {
    // Usually the visuals ask first and the chart only shares their answer, whatever it asks for. Not here: a switch to
    // Crypto and back makes the visuals' data new again (from the market cache), and then that cache runs out first.
    const h = panelHarness({ holdings: BOTH, visuals: ['calendar'], range: '1D' });
    await run(h, async () => {
      await h.open();
      h.yahoo.clock.t += 50 * 60_000;
      await h.send({ type: 'setView', view: 'crypto' });
      await h.send({ type: 'setView', view: 'stocks' });
      h.yahoo.clock.t += 15 * 60_000;
      const before = h.yahoo.count('3mo');
      await h.send({ type: 'setRange', range: '30D' });
      assert.deepStrictEqual(history(h), [0, before + STOCKS.length], 'never 1mo');
      assert.strictEqual(h.panel.currentChart!.errors.length, 0);
      h.yahoo.clock.t += 61 * 60_000;
      await h.send({ type: 'setVisuals', visuals: ['stats'] }); // and a month is enough again
      await h.send({ type: 'setRange', range: '15D' });
      assert.strictEqual(h.yahoo.count('1mo'), STOCKS.length);
    });
  });

  it('starts with the default layout, persists a change and keeps an empty one empty', async () => {
    const h = panelHarness({ holdings: BOTH });
    await run(h, async () => {
      assert.deepStrictEqual(h.panel.visuals, ['donut', 'pl', 'stats', 'spark']);
      await h.open();
      assert.deepStrictEqual(h.model.visuals.items.map((i) => i.id), ['donut', 'pl', 'stats', 'spark']);
      await h.send({ type: 'setVisuals', visuals: ['map', 'nope', 'map', 'donut'] });
      assert.deepStrictEqual(h.panel.visuals, ['map', 'donut']);
      assert.deepStrictEqual(h.state.data.get('stonks.visuals'), ['map', 'donut']);
      assert.deepStrictEqual(h.model.visuals.items.map((i) => i.id), ['map', 'donut']);
      await h.send({ type: 'setVisuals', visuals: 'donut' });
      assert.deepStrictEqual(h.panel.visuals, ['map', 'donut'], 'a non-array is ignored');
      await h.send({ type: 'setVisuals', visuals: [] });
      assert.deepStrictEqual(h.panel.visuals, []);
    });
  });

  it('currency and hidden amounts re-format the visuals without requesting history again', async () => {
    const h = panelHarness({ holdings: BOTH, visuals: ['donut', 'daily'], range: '1D' });
    await run(h, async () => {
      await h.open();
      const json = () => JSON.stringify(h.model.visuals.items);
      assert.ok(json().includes('₹'));
      await h.controller.setBaseCurrency('USD');
      await settle();
      assert.ok(json().includes('$') && !json().includes('₹'), json().slice(0, 300));
      await h.controller.toggleHideAmounts();
      await settle();
      assert.ok(!json().includes('$') && !json().includes('₹'));
      assert.deepStrictEqual(history(h), [STOCKS.length, 0]);
    });
  });

  it('a failed symbol is reported once: by the daily chart when there is one, else as a warning', async () => {
    const h = panelHarness({ holdings: STOCKS, visuals: ['stats'] });
    h.yahoo.fail = (url) => url.includes('/TCS.NS?range=1mo');
    const charts = () => h.posted.flatMap((m) => (m.type === 'history' && m.chart ? [m.chart] : []));
    const visualWarnings = () => h.model.warnings.filter((w) => w.includes('visuals'));
    await run(h, async () => {
      await h.open();
      assert.deepStrictEqual(charts().pop()!.errors.length, 1);
      assert.ok(charts().pop()!.errors[0].startsWith('NSE:TCS: '));
      assert.deepStrictEqual(visualWarnings(), []);
      await h.send({ type: 'setRange', range: '1D' });
      assert.strictEqual(visualWarnings().length, 1);
      assert.ok(visualWarnings()[0].startsWith('Price history unavailable for the visuals (NSE:TCS: '));
      await h.send({ type: 'setRange', range: '15D' });
      assert.deepStrictEqual(visualWarnings(), []);
      const states = h.posted.filter((m) => m.type === 'state');
      assert.ok(states.every((m) => m.type !== 'state' || m.model.chartRange === '1D' || !m.model.warnings.some((w) => w.includes('visuals'))), 'not even for a moment');
    });
  });

  it('a failure the chart does not have is still reported on a daily range', async () => {
    const h = panelHarness({ holdings: STOCKS, visuals: ['donut'] });
    await run(h, async () => {
      await h.open(); // the chart has its month
      h.yahoo.fail = (url) => url.includes('/TCS.NS?range=3mo');
      await h.send({ type: 'setVisuals', visuals: ['calendar'] });
      assert.strictEqual(h.model.warnings.filter((w) => w.includes('visuals (NSE:TCS: ')).length, 1);
    });
  });

  it('a failed three-month request does not take the month away from the chart', async () => {
    const h = panelHarness({ holdings: STOCKS, visuals: [] });
    await run(h, async () => {
      await h.open();
      const before = h.panel.currentChart!.values.length;
      h.yahoo.fail = (url) => url.includes('range=3mo');
      await h.send({ type: 'setVisuals', visuals: ['calendar'] });
      await h.send({ type: 'setRange', range: '15D' });
      assert.deepStrictEqual(h.panel.currentChart!.errors, []);
      await h.send({ type: 'setRange', range: '30D' });
      assert.strictEqual(h.panel.currentChart!.values.length, before);
      assert.strictEqual(h.yahoo.count('1mo'), STOCKS.length, 'from the cache');
    });
  });

  it('a holding removed while history loads is not requested any more', async () => {
    const h = panelHarness({ holdings: STOCKS, visuals: ['calendar'], range: '1D' });
    await run(h, async () => {
      h.yahoo.holdHistory = true;
      await h.open();
      await h.store.remove(STOCKS[5].id); // NVDA: the 4 requests in flight are for the first four
      await settle();
      await h.yahoo.release();
      assert.deepStrictEqual([h.yahoo.count('3mo'), h.yahoo.count('3mo', 'NVDA')], [5, 0]);
      assert.deepStrictEqual(h.statuses(), { calendar: 'ready' });
    });
  });

  it('nothing is built for a closed or hidden panel', async () => {
    const h = panelHarness({ holdings: BOTH, visuals: [] });
    const original = QUOTE_BUILDERS.donut;
    let runs = 0;
    QUOTE_BUILDERS.donut = (...a) => (runs++, original(...a));
    try {
      await run(h, async () => {
        await h.refresh();
        await h.panel.setVisuals(['donut']);
        assert.strictEqual(runs, 0, 'closed');
        await h.open();
        assert.ok(runs > 0);
        await h.setVisible(false);
        runs = 0;
        await h.refresh();
        await h.panel.setView('crypto');
        assert.strictEqual(runs, 0, 'hidden');
        await h.setVisible(true);
        assert.ok(runs > 0);
        assert.deepStrictEqual(h.statuses(), { donut: 'ready' });
      });
    } finally {
      QUOTE_BUILDERS.donut = original;
    }
  });

  it('records the cards the webview reports drawing', async () => {
    const h = panelHarness({ holdings: BOTH });
    await run(h, async () => {
      await h.open();
      await h.send({ type: 'diag', visuals: ['donut', 'pl', 'junk'] });
      assert.deepStrictEqual(h.panel.diagnostics.visuals, ['donut', 'pl']);
    });
  });
});
