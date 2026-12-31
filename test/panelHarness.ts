/**
 * Runs the real PortfolioPanel outside VS Code: a minimal stand-in for the `vscode` module, a fake webview panel, and
 * a real controller and market service over the fake Yahoo. Until dispose() the fake Yahoo's clock is the time for
 * everything, Date.now() included (the panel reads that).
 */
import type { ImportDialogs } from '../src/import/session';
import type { ResolveDeps } from '../src/import/resolve';
import { MarketDataService } from '../src/market/marketData';
import { PanelPrefs, VISUALS_KEY, CHART_RANGE_KEY } from '../src/panel/prefs';
import type { ImportModel } from '../src/panel/importModel';
import type { ToWebview } from '../src/panel/protocol';
import type { PanelModel } from '../src/panel/model';
import type { PortfolioPanel as Panel } from '../src/ui/portfolioPanel';
import type { VisualId } from '../src/panel/visuals';
import { PortfolioController } from '../src/portfolio/controller';
import { HOLDINGS_KEY, HoldingsStore } from '../src/portfolio/store';
import { DEFAULT_SETTINGS, Settings } from '../src/settings';
import { ChartRange, Holding } from '../src/types';
import { Emitter } from '../src/util/emitter';
import { FakeSettings, MemStore } from './controllerSetup';
import { FakeTimers } from './fakeTimers';
import { FakeYahoo, fakeYahoo, settle } from './visualsHelpers';

function fakeWebviewPanel() {
  const received = new Emitter<unknown>();
  const viewState = new Emitter<void>();
  const disposed = new Emitter<void>();
  const posted: ToWebview[] = [];
  const panel = {
    visible: true,
    webview: {
      html: '',
      cspSource: 'x',
      asWebviewUri: (u: unknown) => u,
      onDidReceiveMessage: received.event,
      postMessage: async (m: ToWebview) => (posted.push(JSON.parse(JSON.stringify(m))), true),
    },
    onDidChangeViewState: viewState.event,
    onDidDispose: disposed.event,
    reveal: () => undefined,
    dispose: () => disposed.fire(),
  };
  return { panel, posted, received, viewState };
}

let current: ReturnType<typeof fakeWebviewPanel>;
const vscodeStub = {
  window: { createWebviewPanel: () => current.panel, showErrorMessage: async () => undefined },
  commands: { executeCommand: async () => undefined },
  ViewColumn: { Active: -1 },
  Uri: { joinPath: (_base: unknown, ...parts: string[]) => ({ toString: () => parts.join('/') }) },
};

function loadPanelClass(): typeof Panel {
  const Module = require('module');
  const original = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    return request === 'vscode' ? vscodeStub : original.call(this, request, ...rest);
  };
  try {
    return require('../src/ui/portfolioPanel').PortfolioPanel;
  } finally {
    Module._load = original;
  }
}

export interface HarnessOptions {
  holdings: Holding[];
  /** Saved layout; undefined = nothing saved (the default layout). */
  visuals?: VisualId[];
  range?: ChartRange;
  settings?: Partial<Settings>;
  yahoo?: FakeYahoo;
  /** For the import. Without them no file is chosen, and every symbol is found. */
  dialogs?: Partial<ImportDialogs>;
  lookups?: ResolveDeps;
  /** Also replaces setTimeout: `timers.advance()` then moves the clock and fires what is due. */
  fakeTimers?: boolean;
}

const realNow = Date.now;

export function panelHarness(opts: HarnessOptions) {
  const PortfolioPanel = loadPanelClass();
  const yahoo = opts.yahoo ?? fakeYahoo();
  const now = () => yahoo.clock.t;
  Date.now = now;
  const timers = new FakeTimers(yahoo.clock);
  if (opts.fakeTimers) timers.install();
  const market = new MarketDataService({ fetch: yahoo.fetch, getFinnhubKey: () => undefined, now });
  const state = new MemStore();
  state.data.set(HOLDINGS_KEY, opts.holdings);
  if (opts.visuals) state.data.set(VISUALS_KEY, opts.visuals);
  if (opts.range) state.data.set(CHART_RANGE_KEY, opts.range);
  const store = new HoldingsStore(state);
  const settings = new FakeSettings({ ...DEFAULT_SETTINGS, ...opts.settings });
  const controller = new PortfolioController({ store, market, settings, now, random: () => 0 });
  const prefs = new PanelPrefs(state);
  const panel = new PortfolioPanel({} as never, controller, prefs, {
    store,
    lookups: opts.lookups ?? { quote: (ref) => market.checkQuote(ref), findIsin: (isin) => market.findIsin(isin) },
    dialogs: { pickFile: async () => undefined, confirm: async () => false, notify: async () => false, ...opts.dialogs },
  });
  current = fakeWebviewPanel();
  const web = current;

  const h = {
    yahoo,
    timers,
    panel,
    controller,
    store,
    state,
    posted: web.posted,
    /** Opens the panel as the extension does: quotes first, then the webview says it is ready. */
    async open() {
      await controller.refresh('manual');
      panel.show();
      web.received.fire({ type: 'ready' });
      await settle();
    },
    async send(message: unknown) {
      web.received.fire(message);
      await settle();
    },
    async setVisible(visible: boolean) {
      web.panel.visible = visible;
      web.viewState.fire();
      await settle();
    },
    async refresh() {
      await controller.refresh('manual');
      await settle();
    },
    async close() {
      web.panel.dispose();
      await settle();
    },
    /** The import screen last posted; null = none. */
    get importModel(): ImportModel | null | undefined {
      return web.posted.filter((m): m is Extract<ToWebview, { type: 'import' }> => m.type === 'import').at(-1)?.model;
    },
    get model(): PanelModel {
      const states = web.posted.filter((m): m is Extract<ToWebview, { type: 'state' }> => m.type === 'state');
      return states[states.length - 1].model;
    },
    statuses(): Record<string, string> {
      return Object.fromEntries(h.model.visuals.items.map((i) => [i.id, i.status]));
    },
    dispose() {
      panel.dispose();
      controller.dispose();
      timers.uninstall();
      Date.now = realNow;
    },
  };
  return h;
}
