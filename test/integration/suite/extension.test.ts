import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { MarketDataService } from '../../../src/market/marketData';
import { FileQuoteCacheStorage, SharedQuoteCache } from '../../../src/market/quoteCache';
import { PortfolioController } from '../../../src/portfolio/controller';
import { buildStatusBarModel } from '../../../src/statusBarModel';
import { VsCodeSettings } from '../../../src/ui/vscodeSettings';
import type { PortfolioSnapshot } from '../../../src/portfolio/controller';
import { DEFAULT_VISUALS, VisualId, VISUALS } from '../../../src/panel/visuals';
import type { StonksTestApi } from '../../../src/testApi';

const EXTENSION_ID = 'venkateshkamat.stonks-watch';
const NETWORK_TIMEOUT = 60_000;

let ext: vscode.Extension<StonksTestApi | undefined>;
let api: StonksTestApi;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor<T>(what: string, fn: () => T | undefined | false, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${what}`);
    await sleep(100);
  }
}

function webviewTabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .filter((t) => t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith('stonks.portfolio'));
}

async function clearPins(): Promise<void> {
  for (const p of api.pins.list()) await api.pins.remove(p);
}

async function clearHoldings(): Promise<void> {
  for (const h of api.store.list()) await api.store.remove(h.id);
}

/** Puts the settings the tests touch back to their defaults in both scopes. */
async function resetSettings(): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('stonks');
  for (const key of ['baseCurrency', 'refreshIntervalSeconds', 'statusBarDuration', 'extendedHours']) {
    await cfg.update(key, undefined, vscode.ConfigurationTarget.Global);
    await cfg.update(key, undefined, vscode.ConfigurationTarget.Workspace);
  }
}

/**
 * CSP violations the webview reported, minus the one known-harmless one: TradingView's loader always injects an inline
 * <style> with rules for its optional `.tradingview-widget-copyright` footer (which we do not use; our own note
 * replaces it), and our strict style-src blocks it. Anything else would be a real problem.
 */
function unexpectedCspViolations(violations: readonly string[]): string[] {
  const knownBenign = /^style-src-elem inline @.*external-embedding\/embed-widget-[a-z-]+\.js:\d+/; // sourceFile is truncated by the webview
  return violations.filter((v) => !knownBenign.test(v));
}

function describeErrors(s: PortfolioSnapshot): string {
  return s.errors.map((e) => `${e.label}: ${e.message}`).join('; ') || '(none)';
}

describe(`Stonks in ${process.env.STONKS_IT_TARGET ?? 'editor'} ${vscode.version}`, function () {
  before(async function () {
    console.log(`[stonks-it] host: ${vscode.env.appName} (vscode API ${vscode.version})`);
    const found = vscode.extensions.getExtension<StonksTestApi | undefined>(EXTENSION_ID);
    assert.ok(found, `extension ${EXTENSION_ID} not found in the host`);
    ext = found;
    const exported = await ext.activate();
    assert.ok(exported, 'activate() returned no test API (is STONKS_INTEGRATION_TEST=1 set?)');
    api = exported;
    await clearHoldings();
  });

  after(async function () {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    if (api) {
      await clearHoldings();
      await clearPins();
    }
    // Back to the default (unset) value in whichever scope toggleHideAmounts wrote to.
    await vscode.workspace.getConfiguration('stonks').update('hideAmounts', undefined, vscode.ConfigurationTarget.Global);
    await vscode.workspace.getConfiguration('stonks').update('hideAmounts', undefined, vscode.ConfigurationTarget.Workspace);
    await resetSettings();
  });

  it('activates on startup', () => {
    assert.strictEqual(ext.isActive, true);
  });

  it('registers every contributed command', async () => {
    const contributed: string[] = ext.packageJSON.contributes.commands.map((c: { command: string }) => c.command);
    for (const id of ['stonks.setBaseCurrency', 'stonks.setRefreshInterval', 'stonks.setStatusBarDuration', 'stonks.pinTicker', 'stonks.unpinTicker']) assert.ok(contributed.includes(id), `manifest is missing ${id}`);
    assert.ok(contributed.length >= 8, `expected the manifest to contribute commands, got ${contributed.length}`);
    const all = new Set(await vscode.commands.getCommands(true));
    const missing = contributed.filter((c) => !all.has(c));
    assert.deepStrictEqual(missing, [], `commands not registered: ${missing.join(', ')}`);
  });

  it('shows an idle status bar item with no holdings', () => {
    assert.strictEqual(api.statusBar.text, '$(graph) Stonks');
    assert.strictEqual(api.statusBar.command, 'stonks.openPortfolio');
    assert.match(api.statusBar.tooltip, /Add holdings/);
  });

  describe('with seeded holdings and live data (no Finnhub key)', () => {
    before(async () => {
      await api.store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
      await api.store.add({ symbol: 'RELIANCE', market: 'NSE', quantity: 1, buyPrice: 1000 });
      await api.store.add({ symbol: 'BTC', market: 'CRYPTO', quantity: 1, buyPrice: 10_000 });
    });

    it('fetches quotes for AAPL, RELIANCE (NSE) and BTC from Yahoo and updates the status bar', async function () {
      this.timeout(NETWORK_TIMEOUT + 10_000);
      let snap: PortfolioSnapshot | undefined;
      // The shared quote cache may hold quotes from an earlier run, and closed markets are not re-fetched on their own:
      // force a live fetch so this test really exercises the network.
      const startedAt = Date.now();
      await api.controller.refresh('manual');
      try {
        snap = await waitFor(
          'a completed refresh for all three holdings',
          () => {
            const s = api.controller.snapshot;
            return !s.loading && (s.lastUpdated ?? 0) >= startedAt && s.holdings.length === 3 && s.holdings.every((r) => r.quote || r.error) ? s : undefined;
          },
          NETWORK_TIMEOUT,
        );
      } catch (e) {
        throw new Error(`${(e as Error).message}. Snapshot errors: ${describeErrors(api.controller.snapshot)}. Is the network reachable?`);
      }
      const failed = snap.holdings.filter((r) => !r.quote);
      assert.deepStrictEqual(
        failed.map((r) => `${r.holding.market}:${r.holding.symbol} -> ${r.error}`),
        [],
        `quote fetch failed (network down or Yahoo blocked?). Errors: ${describeErrors(snap)}`,
      );
      for (const r of snap.holdings) assert.ok(r.quote!.price > 0, `${r.holding.symbol} has no positive price`);
      assert.deepStrictEqual(snap.sources, ['yahoo'], 'without a Finnhub key every quote should come from Yahoo');
      assert.ok(snap.totals, 'expected portfolio totals');
      assert.match(api.statusBar.text, /^\$\(graph\) Stocks [+-]?\d+\.\d{2}% \| Crypto [+-]?\d+\.\d{2}%$/, `unexpected status bar text: ${api.statusBar.text}`);
      assert.match(api.statusBar.tooltip, /Stocks: P\/L [+-]?\d+\.\d{2}%/);
      assert.match(api.statusBar.tooltip, /Crypto: P\/L [+-]?\d+\.\d{2}%/);
      assert.match(api.statusBar.tooltip, /Overall:/);
      assert.match(api.statusBar.tooltip, /Yahoo Finance/);
      assert.match(api.statusBar.tooltip, /Value:/);
    });

    it('stores fetched quotes in the shared cache, and a new window renders the status bar from it before any network request', () => {
      const file = path.join(api.cacheDir, 'quotes.json');
      assert.ok(fs.existsSync(file), `no shared quote cache at ${file}`);
      const entries = JSON.parse(fs.readFileSync(file, 'utf8')).entries as Record<string, { at: number }>;
      for (const key of ['q:US:AAPL', 'q:NSE:RELIANCE', 'q:CRYPTO:BTC', 'fx']) assert.ok(entries[key], `cache has no ${key} (has: ${Object.keys(entries).join(', ')})`);

      // What a second editor window (or this one after a restart) does on activation: build a controller over the cache.
      const offline = new MarketDataService({
        fetch: () => Promise.reject(new Error('the network must not be used for the first render')),
        getFinnhubKey: () => undefined,
      });
      const fresh = new PortfolioController({ store: api.store, market: offline, settings: new VsCodeSettings(), cache: new SharedQuoteCache(new FileQuoteCacheStorage(api.cacheDir)) });
      try {
        const model = buildStatusBarModel(fresh.snapshot);
        assert.strictEqual(model.text, api.statusBar.text, 'cached first render equals the live status bar');
        assert.match(model.text, /^\$\(graph\) Stocks [+-]?\d+\.\d{2}% \| Crypto [+-]?\d+\.\d{2}%$/);
        assert.ok(fresh.snapshot.lastUpdated !== undefined && !fresh.snapshot.loading);
      } finally {
        fresh.dispose();
      }
    });

    it('toggleHideAmounts flips the setting and hides amounts in the status bar tooltip', async () => {
      const cfg = () => vscode.workspace.getConfiguration('stonks');
      assert.strictEqual(cfg().get('hideAmounts'), false);
      await vscode.commands.executeCommand('stonks.toggleHideAmounts');
      await waitFor('hideAmounts=true', () => cfg().get('hideAmounts') === true);
      await waitFor('tooltip without amounts', () => !/Value:/.test(api.statusBar.tooltip));
      await vscode.commands.executeCommand('stonks.toggleHideAmounts');
      await waitFor('hideAmounts=false', () => cfg().get('hideAmounts') === false);
      await waitFor('tooltip with amounts', () => /Value:/.test(api.statusBar.tooltip));
    });

    it('setBaseCurrency writes stonks.baseCurrency and re-bases the status bar tooltip', async function () {
      this.timeout(NETWORK_TIMEOUT);
      const cfg = () => vscode.workspace.getConfiguration('stonks');
      assert.strictEqual(cfg().get('baseCurrency'), 'INR');
      try {
        await vscode.commands.executeCommand('stonks.setBaseCurrency', 'USD');
        await waitFor('baseCurrency=USD', () => cfg().get('baseCurrency') === 'USD');
        await waitFor('snapshot in USD with totals', () => api.controller.snapshot.baseCurrency === 'USD' && api.controller.snapshot.totals?.currency === 'USD' && !api.controller.snapshot.loading, NETWORK_TIMEOUT);
        await waitFor('USD amounts in the tooltip', () => /Value: \$/.test(api.statusBar.tooltip));
      } finally {
        await cfg().update('baseCurrency', undefined, vscode.ConfigurationTarget.Global);
        await cfg().update('baseCurrency', undefined, vscode.ConfigurationTarget.Workspace);
      }
      await waitFor('baseCurrency back to INR', () => api.controller.snapshot.baseCurrency === 'INR');
    });

    it('setRefreshInterval writes stonks.refreshIntervalSeconds and reschedules the controller', async () => {
      const cfg = () => vscode.workspace.getConfiguration('stonks');
      assert.strictEqual(cfg().get('refreshIntervalSeconds'), 60);
      try {
        await vscode.commands.executeCommand('stonks.setRefreshInterval', 120);
        await waitFor('refreshIntervalSeconds=120', () => cfg().get('refreshIntervalSeconds') === 120);
        await waitFor('controller using 120s', () => api.controller.currentRefreshIntervalSeconds === 120);
      } finally {
        await cfg().update('refreshIntervalSeconds', undefined, vscode.ConfigurationTarget.Global);
        await cfg().update('refreshIntervalSeconds', undefined, vscode.ConfigurationTarget.Workspace);
      }
      await waitFor('controller back to 60s', () => api.controller.currentRefreshIntervalSeconds === 60);
    });

    it('setStatusBarDuration writes stonks.statusBarDuration and prefixes the status bar numbers with it', async function () {
      this.timeout(NETWORK_TIMEOUT + 10_000);
      const cfg = () => vscode.workspace.getConfiguration('stonks');
      assert.strictEqual(cfg().get('statusBarDuration'), 'Total');
      const totalText = api.statusBar.text;
      assert.match(totalText, /^\$\(graph\) Stocks [+-]?\d+\.\d{2}% \| Crypto [+-]?\d+\.\d{2}%$/);
      try {
        await vscode.commands.executeCommand('stonks.setStatusBarDuration', '1D');
        await waitFor('statusBarDuration=1D', () => cfg().get('statusBarDuration') === '1D');
        await waitFor('1D text', () => /^\$\(graph\) Stocks 1D [+-]?\d+\.\d{2}% \| Crypto 1D [+-]?\d+\.\d{2}%$/.test(api.statusBar.text));
        assert.match(api.statusBar.tooltip, /Total P\/L: [+-]?\d+\.\d{2}%/, 'the tooltip still has the total');
        assert.strictEqual(api.controller.snapshot.window, undefined, '1D needs no price history');

        await vscode.commands.executeCommand('stonks.setStatusBarDuration', '30D');
        await waitFor('statusBarDuration=30D', () => cfg().get('statusBarDuration') === '30D');
        await waitFor('30D text (needs the daily history)', () => /^\$\(graph\) Stocks 30D [+-]?\d+\.\d{2}% \| Crypto 30D [+-]?\d+\.\d{2}%$/.test(api.statusBar.text), NETWORK_TIMEOUT);
        assert.match(api.statusBar.tooltip, /30-day P\/L: [+-]?\d+\.\d{2}% \([+-]/);
        assert.match(api.statusBar.tooltip, /Total P\/L: /);
      } finally {
        await cfg().update('statusBarDuration', undefined, vscode.ConfigurationTarget.Global);
        await cfg().update('statusBarDuration', undefined, vscode.ConfigurationTarget.Workspace);
      }
      await waitFor('back to the total (unprefixed) text', () => api.controller.snapshot.statusBarDuration === 'Total' && api.statusBar.text.replace(/[+-]?\d+\.\d{2}%/g, 'N') === totalText.replace(/[+-]?\d+\.\d{2}%/g, 'N'));
    });

    it('pinning a holding and an index creates status bar items right after the main item; unpinning removes them', async function () {
      this.timeout(NETWORK_TIMEOUT);
      assert.strictEqual(api.panel.isOpen, false, 'index pins must work with the panel closed');
      assert.strictEqual(api.statusBar.pins.length, 0);
      try {
        await vscode.commands.executeCommand('stonks.pinTicker', 'h:US:AAPL');
        const aapl = await waitFor('AAPL pin with a quote', () => api.statusBar.pins.find((p) => p.key === 'h:US:AAPL' && /^AAPL \$[\d,]+\.\d{2} [+-]?\d+\.\d{2}%$/.test(p.text)), NETWORK_TIMEOUT);
        assert.match(aapl.tooltip, /^AAPL \(US\)\n/);
        assert.match(aapl.tooltip, /Your P\/L: [+-]?\d+\.\d{2}%/, 'holding pins show the aggregated P/L %');
        assert.strictEqual(aapl.command, 'stonks.openPortfolio');
        assert.ok(aapl.priority < api.statusBar.priority!, 'the pin is placed to the right of the main item');

        await vscode.commands.executeCommand('stonks.pinTicker', 'm:^NSEI');
        const nifty = await waitFor('NIFTY 50 pin with a quote (fetched without the panel)', () => api.statusBar.pins.find((p) => p.key === 'm:^NSEI' && /^NIFTY 50 [\d,]+\.\d{2} [+-]?\d+\.\d{2}%$/.test(p.text)), NETWORK_TIMEOUT);
        assert.ok(!/Your P\/L/.test(nifty.tooltip));
        const order = api.statusBar.pins;
        assert.deepStrictEqual(order.map((p) => p.key), ['h:US:AAPL', 'm:^NSEI'], 'pin order');
        assert.ok(order[0].priority > order[1].priority, 'later pins are further right');
        assert.deepStrictEqual(api.pins.list().map((p) => (p.kind === 'holding' ? `h:${p.market}:${p.symbol}` : `m:${p.symbol}`)), ['h:US:AAPL', 'm:^NSEI']);
        assert.strictEqual(api.controller.snapshot.indices.length, 0, 'the markets table is not loaded while the panel is closed');

        await vscode.commands.executeCommand('stonks.unpinTicker', 'h:US:AAPL');
        await waitFor('AAPL pin removed', () => api.statusBar.pins.length === 1 && api.statusBar.pins[0].key === 'm:^NSEI');
        await vscode.commands.executeCommand('stonks.pinTicker', 'h:US:NOTMINE'); // unknown holding: warns, pins nothing
        await sleep(200);
        assert.strictEqual(api.pins.list().length, 1);
      } finally {
        await clearPins();
      }
      await waitFor('all pins removed', () => api.statusBar.pins.length === 0);
    });

    it('openPortfolio creates exactly one panel, even when called twice', async () => {
      assert.strictEqual(webviewTabs().length, 0);
      await vscode.commands.executeCommand('stonks.openPortfolio');
      await waitFor('first panel tab', () => webviewTabs().length === 1);
      await vscode.commands.executeCommand('stonks.openPortfolio');
      await sleep(500);
      assert.strictEqual(webviewTabs().length, 1, 'a second panel was created');
      assert.strictEqual(webviewTabs()[0].label, 'Stonks Portfolio');
      assert.strictEqual(api.panel.isOpen, true);
    });

    it('webview loads its script under the real CSP, loads Chart.js and renders the chart without errors', async function () {
      this.timeout(NETWORK_TIMEOUT + 10_000);
      await waitFor('webview ready message (script blocked by CSP?)', () => api.panel.diagnostics.ready, 20_000);
      try {
        await waitFor('chart rendered', () => api.panel.diagnostics.chartRendered === true || api.panel.diagnostics.errors.length > 0, NETWORK_TIMEOUT);
      } catch {
        /* fall through to the descriptive assertions below */
      }
      const d = api.panel.diagnostics;
      assert.deepStrictEqual(d.errors, [], `webview reported errors: ${d.errors.join(' | ')}`);
      assert.strictEqual(d.ready, true);
      assert.strictEqual(d.chartLib, true, 'Chart.js did not load in the webview (typeof Chart === "undefined")');
      assert.strictEqual(api.panel.view, 'stocks', 'default view');
      assert.strictEqual(d.view, 'stocks');
      assert.strictEqual(d.viewButtons, 3, 'the Stocks | Crypto | Heatmap switcher should be rendered');
      assert.strictEqual(d.holdingRows, 2, 'the Stocks view shows the 2 seeded stock holdings (AAPL, RELIANCE), not BTC');
      assert.strictEqual(d.currencyButtons, 2, 'the INR | USD toggle should be rendered in the header');
      assert.ok((d.pinButtons ?? 0) >= 3, `every holding row has a pin button, got ${d.pinButtons}`);
      assert.strictEqual(d.rangeButtons, 3, 'the 1D | 15D | 30D selector should be rendered above the chart');
      assert.strictEqual(api.panel.range, '30D', 'default range');
      assert.strictEqual(api.panel.currentChart?.range, '30D');
      assert.strictEqual(api.panel.currentChart?.baseline.length, api.panel.currentChart?.values.length, 'the break-even line has a point per plotted value');
      assert.ok((api.panel.currentChart?.runs.length ?? 0) >= 1, 'the line is split into green/red runs');
      assert.strictEqual(d.chartRendered, true, 'the chart was not rendered (history fetch failed or chart code threw)');
      assert.deepStrictEqual(d.errors, [], 'the green/red split chart rendered without webview errors');
    });

    it('visuals: draws the default layout, then all, none and a reordered one; the layout survives reopening the panel; no CSP or script errors', async function () {
      this.timeout(NETWORK_TIMEOUT + 60_000);
      const diag = () => api.panel.diagnostics;
      const drawn = (ids: readonly VisualId[]) => waitFor(`visuals drawn: ${ids.join() || '(none)'}`, () => diag().visuals?.join() === ids.join(), 20_000);
      const healthy = () => {
        assert.deepStrictEqual(unexpectedCspViolations(diag().cspViolations), [], `CSP violations: ${diag().cspViolations.join(' | ')}`);
        assert.deepStrictEqual(diag().errors, [], `webview reported errors: ${diag().errors.join(' | ')}`);
      };
      const reopen = async () => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await waitFor('panel closed', () => !api.panel.isOpen);
        await vscode.commands.executeCommand('stonks.openPortfolio');
        await waitFor('webview ready after reopen', () => diag().ready, 20_000);
      };
      const setHidden = async (hidden: boolean) => {
        const get = () => vscode.workspace.getConfiguration('stonks').get('hideAmounts');
        if (get() !== hidden) await vscode.commands.executeCommand('stonks.toggleHideAmounts');
        await waitFor(`hideAmounts=${hidden}`, () => get() === hidden && api.controller.snapshot.hideAmounts === hidden);
      };
      try {
        assert.deepStrictEqual(api.panel.visuals, [...DEFAULT_VISUALS]);
        await drawn(DEFAULT_VISUALS);
        healthy();

        const all = VISUALS.map((d) => d.id);
        await api.panel.setVisuals(all);
        await drawn(all);
        // Time for the three-month history to arrive and every chart to be drawn from it.
        await sleep(6_000);
        assert.deepStrictEqual(diag().visuals, all);
        assert.strictEqual(diag().chartRendered, true, 'the value chart is still there');
        healthy();
        await setHidden(true);
        await sleep(3_000);
        await drawn(all);
        healthy();
        await setHidden(false);

        const reordered: VisualId[] = ['weekday', 'spark', 'map', 'donut'];
        await api.panel.setVisuals(reordered);
        await drawn(reordered);
        await reopen();
        assert.deepStrictEqual(api.panel.visuals, reordered);
        await drawn(reordered);
        healthy();

        await api.panel.setVisuals([]);
        await drawn([]);
        await reopen();
        await waitFor('the stocks view after reopening', () => diag().view === 'stocks' && diag().holdingRows === 2, 20_000);
        assert.deepStrictEqual(api.panel.visuals, [], 'no visuals is a choice that is kept');
        await drawn([]);
        healthy();
      } finally {
        await setHidden(false);
        await api.panel.setVisuals(DEFAULT_VISUALS); // restore the default so persisted state does not leak
      }
      await drawn(DEFAULT_VISUALS);
      await waitFor('chart after reopening', () => diag().chartRendered === true, NETWORK_TIMEOUT);
    });

    it('pre/after-market: the header button fetches live extended-hours prices into a new column; the setting fetches them only while the panel is open on Stocks', async function () {
      this.timeout(NETWORK_TIMEOUT + 30_000);
      const cfg = vscode.workspace.getConfiguration('stonks');
      assert.strictEqual(cfg.get('extendedHours'), false, 'off by default');
      // Stocks view with US holdings: the button is rendered, no column yet, and nothing is fetched on its own.
      await waitFor('the Pre/after-market button', () => api.panel.diagnostics.extendedButtons === 1, 20_000);
      assert.strictEqual(api.panel.diagnostics.extendedColumns, 0, 'no column before anything was fetched');
      assert.strictEqual(api.controller.extendedHoursWatching, false, 'setting off: nothing fetched automatically');
      assert.strictEqual(api.controller.snapshot.extendedHours.fetchedAt, undefined);

      // The button (what its webview message triggers): a real Yahoo request for AAPL, then the column appears.
      await api.panel.fetchExtendedHours();
      const ext = api.controller.snapshot.extendedHours;
      assert.deepStrictEqual(ext.errors, [], `extended-hours fetch failed: ${ext.errors.join('; ')} (network down or Yahoo blocked?)`);
      assert.ok(ext.fetchedAt !== undefined && !ext.fetching, 'the fetch completed');
      const aapl = api.controller.snapshot.holdings.find((r) => r.holding.symbol === 'AAPL')!;
      const reliance = api.controller.snapshot.holdings.find((r) => r.holding.symbol === 'RELIANCE')!;
      assert.strictEqual(reliance.extended, undefined, 'NSE holdings have none');
      if (ext.phase === 'regular') {
        assert.strictEqual(aapl.extended, undefined, 'nothing to show while the US market is open');
      } else if (aapl.extended) {
        // Outside the regular session Yahoo normally has a reading; it matches the phase and is compared with a sane reference.
        assert.strictEqual(aapl.extended.session, ext.phase);
        assert.ok(aapl.extended.price > 0 && aapl.extended.reference > 0);
        assert.ok(Math.abs(aapl.extended.changePercent) < 50, `implausible change ${aapl.extended.changePercent}%`);
      }
      await waitFor('the Pre/After column in the webview', () => api.panel.diagnostics.extendedColumns === 1, 20_000);
      assert.deepStrictEqual(api.panel.diagnostics.errors, []);

      // With the setting on, the panel (open, Stocks view) is what keeps them fetched; the Crypto view and closing it stop that.
      try {
        await cfg.update('extendedHours', true, vscode.ConfigurationTarget.Global);
        await waitFor('automatic fetching while the panel is open on Stocks', () => api.controller.extendedHoursWatching);
        await api.panel.setView('crypto');
        await waitFor('no automatic fetching on the Crypto view', () => !api.controller.extendedHoursWatching);
        await api.panel.setView('stocks');
        await waitFor('automatic fetching again on Stocks', () => api.controller.extendedHoursWatching);
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await waitFor('panel closed', () => !api.panel.isOpen);
        assert.strictEqual(api.controller.extendedHoursWatching, false, 'panel closed: never fetched automatically');
        await vscode.commands.executeCommand('stonks.openPortfolio');
        await waitFor('panel reopened', () => api.panel.isOpen);
        await waitFor('automatic fetching on the reopened panel', () => api.controller.extendedHoursWatching);
      } finally {
        // Whatever happened above, leave the setting, the view and the panel as the next tests expect them.
        await cfg.update('extendedHours', undefined, vscode.ConfigurationTarget.Global);
        await cfg.update('extendedHours', undefined, vscode.ConfigurationTarget.Workspace);
        if (api.panel.view !== 'stocks') await api.panel.setView('stocks');
        if (!api.panel.isOpen) await vscode.commands.executeCommand('stonks.openPortfolio');
      }
      await waitFor('setting off again', () => !api.controller.extendedHoursWatching);
      await waitFor('panel open on the Stocks view with its rows and markets', () => api.panel.isOpen && api.panel.diagnostics.ready && api.panel.diagnostics.view === 'stocks' && api.panel.diagnostics.holdingRows === 2, 20_000);
      await waitFor('no leftover automatic fetching or pending refresh', () => !api.controller.snapshot.loading && !api.controller.snapshot.extendedHours.fetching, NETWORK_TIMEOUT);
    });

    it('switching to the Crypto view shows only BTC, major-coin quotes and a crypto-only chart; the choice persists', async function () {
      this.timeout(NETWORK_TIMEOUT + 10_000);
      try {
        await waitFor('index rows in the Stocks view', () => (api.panel.diagnostics.marketRows ?? 0) >= 6, NETWORK_TIMEOUT);
        assert.ok(api.controller.snapshot.indices.length === 6 && api.controller.snapshot.coins.length === 0, 'the Stocks view loads indices only');

        await api.panel.setView('crypto');
        assert.strictEqual(api.panel.view, 'crypto');
        await waitFor('webview shows the crypto view with 1 holding row', () => api.panel.diagnostics.view === 'crypto' && api.panel.diagnostics.holdingRows === 1, 20_000);
        try {
          await waitFor('5 coin rows', () => api.panel.diagnostics.marketRows === 5, NETWORK_TIMEOUT);
        } catch (e) {
          const snap = api.controller.snapshot;
          throw new Error(`${(e as Error).message}. marketRows=${api.panel.diagnostics.marketRows} view=${api.panel.diagnostics.view} coins=${snap.coins.length} loading=${snap.loading}. Snapshot errors: ${describeErrors(snap)}`);
        }
        const snap = api.controller.snapshot;
        assert.strictEqual(snap.indices.length, 0, 'indices are no longer fetched in the Crypto view');
        assert.ok(snap.coins.length === 5 && snap.coins.every((c) => c.quote && c.quote.price > 0), `coin quotes: ${snap.coins.map((c) => `${c.index.name}:${c.error ?? 'ok'}`).join(', ')}`);
        const chart = await waitFor('crypto chart', () => (api.panel.currentChart?.key.includes('"crypto"') ? api.panel.currentChart : undefined), NETWORK_TIMEOUT);
        assert.ok(chart.values.length > 0, `crypto chart has no points: ${chart.message ?? ''} ${chart.errors.join('; ')}`);
        await waitFor('chart rendered in the crypto view', () => api.panel.diagnostics.chartRendered === true);
        assert.deepStrictEqual(api.panel.diagnostics.errors, []);

        // A coin can be pinned from the Markets table and shows a dollar price in the status bar.
        await vscode.commands.executeCommand('stonks.pinTicker', 'm:ETH-USD');
        const eth = await waitFor('ETH coin pin', () => api.statusBar.pins.find((p) => p.key === 'm:ETH-USD' && /^ETH \$[\d,]+\.\d{2} [+-]?\d+\.\d{2}%$/.test(p.text)), NETWORK_TIMEOUT);
        assert.strictEqual(eth.command, 'stonks.openPortfolio');
        await vscode.commands.executeCommand('stonks.unpinTicker', 'm:ETH-USD');
        await waitFor('coin pin removed', () => api.statusBar.pins.length === 0);

        // Closing and reopening the panel keeps the Crypto view.
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await waitFor('panel closed', () => !api.panel.isOpen);
        assert.strictEqual(api.controller.snapshot.coins.length, 0, 'coins are only fetched while the Crypto view is open');
        await vscode.commands.executeCommand('stonks.openPortfolio');
        await waitFor('reopened on the crypto view', () => api.panel.diagnostics.ready && api.panel.diagnostics.view === 'crypto' && api.panel.diagnostics.holdingRows === 1, 20_000);
        assert.strictEqual(api.panel.view, 'crypto');
      } finally {
        await api.panel.setView('stocks'); // restore the default so persisted state does not leak
      }
      await waitFor('webview back on stocks with 2 rows', () => api.panel.diagnostics.view === 'stocks' && api.panel.diagnostics.holdingRows === 2, 20_000);
      assert.strictEqual(api.panel.view, 'stocks');
      assert.deepStrictEqual(api.panel.diagnostics.errors, []);
    });

    it('the Heatmap view injects the TradingView widget under the real CSP: container + iframe created, no CSP or script errors, source and view persist', async function () {
      this.timeout(NETWORK_TIMEOUT + 30_000);
      const diag = () => api.panel.diagnostics;
      try {
        assert.strictEqual(diag().heatmapContainer, false, 'no widget (and no TradingView script) outside the Heatmap view');
        await api.panel.setView('heatmap');
        await waitFor('webview on the heatmap view with the widget container', () => diag().view === 'heatmap' && diag().heatmapContainer === true, 20_000);
        assert.strictEqual(diag().viewButtons, 3, 'Stocks | Crypto | Heatmap switcher');
        assert.strictEqual(diag().holdingRows, 0, 'the heatmap view hides the portfolio sections');
        assert.strictEqual(diag().heatmapSource, 'SPX500', 'default source');
        assert.strictEqual(api.controller.snapshot.indices.length + api.controller.snapshot.coins.length, 0, 'no Markets quotes are fetched for the heatmap view');
        await waitFor('TradingView iframe created by the widget script (script-src / frame-src blocked?)', () => diag().heatmapIframe === true || unexpectedCspViolations(diag().cspViolations).length > 0 || diag().errors.length > 0, 45_000);
        await waitFor('TradingView iframe loaded', () => diag().heatmapLoaded === true || unexpectedCspViolations(diag().cspViolations).length > 0, 45_000);
        assert.deepStrictEqual(unexpectedCspViolations(diag().cspViolations), [], `CSP violations in the webview: ${diag().cspViolations.join(' | ')}`);
        assert.deepStrictEqual(diag().errors, [], `webview reported errors: ${diag().errors.join(' | ')}`);
        assert.strictEqual(diag().heatmapIframe, true);
        assert.strictEqual(diag().heatmapLoaded, true);

        // Changing the source re-mounts the widget (a fresh iframe) and is persisted.
        await api.panel.setHeatmapSource('CRYPTO');
        assert.strictEqual(api.panel.heatmapSource, 'CRYPTO');
        await waitFor('crypto coins heatmap mounted', () => diag().heatmapSource === 'CRYPTO' && diag().heatmapIframe === true && diag().heatmapLoaded === true, 45_000);
        assert.deepStrictEqual(unexpectedCspViolations(diag().cspViolations), [], `CSP violations after switching source: ${diag().cspViolations.join(' | ')}`);
        assert.deepStrictEqual(diag().errors, []);

        // The view and the source survive closing and reopening the panel.
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await waitFor('panel closed', () => !api.panel.isOpen);
        await vscode.commands.executeCommand('stonks.openPortfolio');
        await waitFor('reopened on the heatmap view with the crypto source', () => diag().ready && diag().view === 'heatmap' && diag().heatmapSource === 'CRYPTO' && diag().heatmapContainer === true, 20_000);
        await waitFor('widget iframe after reopen', () => diag().heatmapIframe === true && diag().heatmapLoaded === true, 45_000);

        // Leaving the view removes the widget again.
        await api.panel.setView('stocks');
        await waitFor('back on stocks without a widget', () => diag().view === 'stocks' && diag().heatmapContainer === false && diag().holdingRows === 2, 20_000);
        assert.deepStrictEqual(unexpectedCspViolations(diag().cspViolations), []);
        assert.deepStrictEqual(diag().errors, []);
      } finally {
        await api.panel.setHeatmapSource('SPX500'); // restore the defaults so persisted state does not leak
        await api.panel.setView('stocks');
      }
      assert.strictEqual(api.panel.view, 'stocks');
      assert.strictEqual(api.panel.heatmapSource, 'SPX500');
    });

    it('switching the chart range to 1D and 15D loads the matching chart without webview errors, and persists the choice', async function () {
      this.timeout(NETWORK_TIMEOUT + 10_000);
      try {
        await api.panel.setRange('1D');
        const chart1d = await waitFor('1D chart', () => (api.panel.currentChart?.range === '1D' ? api.panel.currentChart : undefined), NETWORK_TIMEOUT);
        assert.match(chart1d.title, /^1-day portfolio value/);
        assert.ok(chart1d.values.length > 0, `1D chart has no points: ${chart1d.message ?? ''} ${chart1d.errors.join('; ')}`);
        assert.ok(chart1d.labels.every((l) => /^\d{2}:\d{2}$/.test(l)), 'the 1D x axis shows times');
        assert.ok(chart1d.values.length <= 120, 'at most ~96 15-minute bars plus partial bars');
        await waitFor('chart rendered for 1D', () => api.panel.diagnostics.chartRendered === true);
        assert.strictEqual(api.panel.range, '1D');

        await api.panel.setRange('15D');
        const chart15 = await waitFor('15D chart', () => (api.panel.currentChart?.range === '15D' ? api.panel.currentChart : undefined), NETWORK_TIMEOUT);
        assert.match(chart15.title, /^15-day portfolio value/);
        assert.ok(chart15.values.length > 5 && chart15.values.length <= 16);
        assert.deepStrictEqual(api.panel.diagnostics.errors, [], 'webview reported errors after switching ranges');
        assert.strictEqual(api.panel.diagnostics.rangeButtons, 3);
      } finally {
        await api.panel.setRange('30D'); // restore the default so persisted state does not leak
      }
      assert.strictEqual(api.panel.range, '30D');
    });

    it('closing the panel and reopening it creates a fresh single panel', async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await waitFor('panel closed', () => webviewTabs().length === 0 && !api.panel.isOpen);
      await vscode.commands.executeCommand('stonks.openPortfolio');
      await waitFor('panel reopened', () => webviewTabs().length === 1);
      await waitFor('webview ready after reopen', () => api.panel.diagnostics.ready, 20_000);
      assert.deepStrictEqual(api.panel.diagnostics.errors, []);
    });

    it('shows a single number once only stocks (or only crypto) remain', async function () {
      this.timeout(NETWORK_TIMEOUT);
      const isBtc = (h: { symbol: string }) => h.symbol === 'BTC';
      const btc = api.store.list().filter(isBtc);
      await api.store.remove(btc[0].id);
      await waitFor('stocks-only text', () => /^\$\(graph\) [+-]?\d+\.\d{2}%$/.test(api.statusBar.text), NETWORK_TIMEOUT);
      assert.ok(!/Crypto:/.test(api.statusBar.tooltip));
      for (const h of api.store.list().filter((x) => !isBtc(x))) await api.store.remove(h.id);
      await api.store.add({ symbol: 'BTC', market: 'CRYPTO', quantity: 1, buyPrice: 10_000 });
      await waitFor('crypto-only text', () => /^\$\(graph\) Crypto [+-]?\d+\.\d{2}%$/.test(api.statusBar.text), NETWORK_TIMEOUT);
    });

    it('returns to the idle status bar once the holdings are removed', async () => {
      await clearHoldings();
      await waitFor('idle status bar', () => api.statusBar.text === '$(graph) Stonks');
    });
  });

});
