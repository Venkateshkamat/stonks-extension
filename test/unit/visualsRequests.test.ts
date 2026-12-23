/** THE KEY REQUIREMENT, counted in requests: the visuals added decide what is fetched, and nothing else does. */
import * as assert from 'assert';
import { panelHarness } from '../panelHarness';
import { fakeYahoo, hold, settle, START_RULES, StartRule, utc } from '../visualsHelpers';
import { QUOTE_BUILDERS } from '../../src/panel/visualModels';
import { DEFAULT_VISUALS, VisualId } from '../../src/panel/visuals';
import { buildStatusBarModel } from '../../src/statusBarModel';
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
    it(`a quarter visual with the chart on ${range}: one 3mo request per symbol, and the chart's own 1mo on a daily range`, async () => {
      const h = panelHarness({ holdings: BOTH, visuals: ALL, range });
      await run(h, async () => {
        await h.open();
        assert.deepStrictEqual(history(h), [range === '1D' ? 0 : STOCKS.length, STOCKS.length]);
        assert.ok(Object.values(h.statuses()).every((s) => s === 'ready'));
        await h.send({ type: 'setRange', range: '30D' });
        await h.send({ type: 'setRange', range: '15D' });
        assert.deepStrictEqual(history(h), [STOCKS.length, STOCKS.length]);
      });
    });
  }

  it('the status bar 30D history is its own 1mo request beside the 3mo of the view, also when it reloads an hour later', async () => {
    const h = panelHarness({ holdings: BOTH, visuals: ['calendar'], settings: { statusBarDuration: '30D' } });
    await run(h, async () => {
      h.panel.show(); // open before the first quotes, as on a slow start
      await h.send({ type: 'ready' });
      await h.refresh();
      assert.deepStrictEqual([h.yahoo.count('3mo'), h.yahoo.count('1mo', 'BTC-USD'), h.yahoo.count('1mo')], [STOCKS.length, 1, BOTH.length]);
      h.yahoo.clock.t += 61 * 60_000;
      await h.refresh();
      assert.deepStrictEqual([h.yahoo.count('3mo'), h.yahoo.count('1mo', 'BTC-USD'), h.yahoo.count('1mo')], [2 * STOCKS.length, 2, 2 * BOTH.length]);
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
      await h.refresh();
      assert.deepStrictEqual(history(h), [0, STOCKS.length], 'the 3mo data in hand serves the month visuals');
      assert.deepStrictEqual(h.statuses(), { stats: 'ready', daily: 'ready', mix: 'ready', spark: 'ready' });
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

describe('visuals: the figures that have nothing to do with them', () => {
  const HOUR = 3600_000;
  const LAYOUTS: Array<[string, VisualId[] | undefined]> = [['the default layout', undefined], ['calendar', ['calendar']], ['all visuals', ALL]];

  /** The status bar (30D and 15D) and the daily charts, fresh and after the hourly reload, and the '1mo' requests made. */
  async function figures(visuals: VisualId[] | undefined, at: number, rule: StartRule) {
    const yahoo = fakeYahoo();
    yahoo.startRule = rule;
    yahoo.clock.t = at;
    const h = panelHarness({ holdings: BOTH, visuals, range: '30D', yahoo, settings: { statusBarDuration: '30D' } });
    return run(h, async () => {
      const seen: string[] = [];
      const look = async () => {
        await h.controller.windowHistoryIdle();
        const { labels, values, errors } = h.panel.currentChart!;
        seen.push(buildStatusBarModel(h.controller.snapshot).text, `${labels.length} points from ${labels[0]}: ${values.join()} ${errors.join()}`);
      };
      h.panel.show(); // the panel's requests go out first, so the others would find them
      await h.send({ type: 'ready' });
      await h.refresh();
      await look();
      yahoo.clock.t += 61 * 60_000;
      await h.refresh();
      await h.controller.setStatusBarDuration('15D');
      await h.send({ type: 'setRange', range: '15D' });
      await look();
      await h.send({ type: 'setRange', range: '30D' });
      await h.send({ type: 'setView', view: 'crypto' });
      await look();
      return { seen, quarters: yahoo.count('3mo'), months: yahoo.calls.filter((u) => u.includes('range=1mo')).sort() };
    });
  }

  for (const rule of START_RULES) {
    it(`the 15D and 30D status bar and charts are the same whatever is on the board, all year ('${rule}' answers)`, async () => {
      const different: string[] = [];
      for (let t = utc('2026-01-01T00:20:00'); t < utc('2027-01-01T00:00:00'); t += 173 * HOUR) {
        const without = await figures([], t, rule);
        assert.match(without.seen[0], /Stocks 30D [+-]?\d+\.\d\d% \| Crypto 30D [+-]?\d+\.\d\d%$/);
        assert.match(without.seen[2], /Stocks 15D [+-]?\d+\.\d\d% \| Crypto 15D [+-]?\d+\.\d\d%$/);
        assert.strictEqual(without.quarters, 0);
        for (const [name, visuals] of LAYOUTS) {
          const withThem = await figures(visuals, t, rule);
          withThem.seen.forEach((x, i) => x === without.seen[i] || different.push(`${new Date(t).toISOString()} ${name}: ${without.seen[i].slice(0, 40)} became ${x.slice(0, 40)}`));
          assert.deepStrictEqual(withThem.months, without.months, 'and ask for the same');
          assert.strictEqual(withThem.quarters > 0, visuals !== undefined, 'the quarter is really loaded');
        }
      }
      assert.deepStrictEqual(different, []);
    }).timeout(60_000);
  }

  it('nor does the status bar change when a visual is added while it is on screen', async () => {
    const yahoo = fakeYahoo();
    yahoo.startRule = 'session';
    yahoo.clock.t = utc('2026-12-21T12:00:00');
    const h = panelHarness({ holdings: BOTH, visuals: [], yahoo, settings: { statusBarDuration: '30D' } });
    await run(h, async () => {
      await h.open();
      await h.controller.windowHistoryIdle();
      const before = buildStatusBarModel(h.controller.snapshot).text;
      await h.send({ type: 'setVisuals', visuals: ['calendar', 'weekday'] });
      for (let i = 0; i < 2; i++) {
        yahoo.clock.t += 61 * 60_000;
        await h.refresh();
        await h.controller.windowHistoryIdle();
        assert.strictEqual(buildStatusBarModel(h.controller.snapshot).text, before);
      }
    });
  });

  it('the chart is drawn when only the three-month requests fail', async () => {
    for (const range of ['15D', '30D'] as const) {
      const h = panelHarness({ holdings: STOCKS, visuals: ['calendar'], range });
      await run(h, async () => {
        h.yahoo.fail = (url) => url.includes('range=3mo');
        await h.open();
        assert.ok(h.panel.currentChart!.values.length >= (range === '30D' ? 20 : 10));
        assert.deepStrictEqual(h.panel.currentChart!.errors, []);
        assert.deepStrictEqual(h.statuses(), { calendar: 'message' });
        assert.strictEqual(h.model.warnings.filter((w) => w.includes('visuals')).length, 1);
      });
    }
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
      await h.timers.advance(9 * MIN);
      assert.strictEqual(h.yahoo.count('3mo', 'TCS.NS'), 2);
      await h.timers.advance(MIN);
      assert.deepStrictEqual([h.yahoo.count('3mo', 'TCS.NS'), warned(h)], [3, false]);
      await h.timers.advance(40 * MIN);
      assert.deepStrictEqual([h.yahoo.count('3mo'), h.yahoo.count('1mo'), quotes()], [STOCKS.length + 2, 0, before], 'and that was all');
    });
  });

  it('is asked for less and less often when Yahoo has nothing: 12 times in 9 hours on screen', async () => {
    const h = harness();
    await run(h, async () => {
      tcsFails(h);
      await h.open();
      const asked: number[] = [];
      for (let minute = 1, seen = 1; minute <= 9 * 60; minute++) {
        await h.timers.advance(MIN);
        if (h.yahoo.count('3mo', 'TCS.NS') === seen) continue;
        seen = h.yahoo.count('3mo', 'TCS.NS');
        asked.push(minute);
      }
      assert.deepStrictEqual(asked, [5, 15, 35, 75, 135, 195, 255, 315, 375, 435, 495]);
    });
  }).timeout(20_000);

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
  it('month visuals and a daily chart share one request per symbol, whichever asks first', async () => {
    for (const range of ['1D', '30D'] as const) {
      const h = panelHarness({ holdings: BOTH, visuals: ['stats'], range, settings: { statusBarDuration: '30D' } });
      await run(h, async () => {
        await h.open();
        await h.send({ type: 'setRange', range: '15D' });
        await h.send({ type: 'setRange', range: '30D' });
        assert.deepStrictEqual(history(h), [BOTH.length, 0]);
      });
    }
  });

  for (const range of ['1D', '30D'] as const) {
    it(`a first start shows key figures, donut and daily profit, in that order, in Stocks and Crypto, from 1mo requests alone (chart on ${range})`, async () => {
      const h = panelHarness({ holdings: BOTH, range });
      const shown = () => h.model.visuals.items.map((i) => [i.id, i.status]);
      const three = [['stats', 'ready'], ['donut', 'ready'], ['daily', 'ready']];
      await run(h, async () => {
        await h.open();
        assert.strictEqual(h.model.view, 'stocks');
        assert.deepStrictEqual(shown(), three);
        assert.deepStrictEqual(history(h), [STOCKS.length, 0]);
        await h.send({ type: 'setView', view: 'crypto' });
        assert.strictEqual(h.model.view, 'crypto');
        assert.deepStrictEqual(shown(), three);
        assert.deepStrictEqual(history(h), [BOTH.length, 0], 'one per symbol, shared with a daily chart');
        assert.strictEqual(h.state.data.has('stonks.visuals'), false, 'nothing is saved until the user changes something');
      });
    });
  }

  it('a layout saved under the old defaults is kept', async () => {
    const old: VisualId[] = ['donut', 'pl', 'stats', 'spark'];
    const h = panelHarness({ holdings: BOTH, visuals: old });
    await run(h, async () => {
      await h.open();
      assert.deepStrictEqual(h.statuses(), { donut: 'ready', pl: 'ready', stats: 'ready', spark: 'ready' });
      assert.deepStrictEqual(h.model.visuals.layout, old);
      assert.deepStrictEqual(h.state.data.get('stonks.visuals'), old);
    });
  });

  it('starts with the default layout, persists a change and keeps an empty one empty', async () => {
    const h = panelHarness({ holdings: BOTH });
    await run(h, async () => {
      assert.deepStrictEqual(h.panel.visuals, DEFAULT_VISUALS);
      await h.open();
      assert.deepStrictEqual(h.model.visuals.items.map((i) => i.id), DEFAULT_VISUALS);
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

  it('a holding removed and added again around a load is requested then', async () => {
    const h = panelHarness({ holdings: STOCKS, visuals: ['mix'], range: '1D' });
    await run(h, async () => {
      await h.controller.refresh('manual');
      h.state.data.set('stonks.holdings', STOCKS.slice(1)); // another window removed RELIANCE: this one's snapshot still has it
      h.panel.show();
      await h.send({ type: 'ready' });
      assert.deepStrictEqual([h.yahoo.count('1mo'), h.yahoo.count('1mo', 'RELIANCE.NS')], [STOCKS.length - 1, 0]);
      h.state.data.set('stonks.holdings', STOCKS);
      await h.refresh();
      assert.deepStrictEqual([h.yahoo.count('1mo'), h.yahoo.count('1mo', 'RELIANCE.NS')], [STOCKS.length, 1]);
      const [mix] = h.model.visuals.items;
      assert.ok(mix.status === 'ready' && mix.data.kind === 'stack' && mix.data.layers.some((l) => l.label === 'RELIANCE'));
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
