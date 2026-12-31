/**
 * Generates dev/preview-data.js: realistic mock view models for dev/preview.html, built with the REAL
 * model builders so the preview always matches what the extension posts.
 *
 *   npm run preview:data
 */
import * as fs from 'fs';
import * as path from 'path';
import { ImportSession } from '../src/import/session';
import { buildChartModel } from '../src/panel/chartModel';
import { buildImportModel, ImportModel } from '../src/panel/importModel';
import { buildPanelModel, historyKey, PanelModel } from '../src/panel/model';
import { buildSnapshot, FetchedData, HistorySeries, PortfolioSnapshot } from '../src/portfolio/controller';
import { holdingPin, Pin, pinKey } from '../src/portfolio/pins';
import { HEATMAP_SOURCES, PanelView, PANEL_VIEWS, viewGroup } from '../src/panel/views';
import { buildVisualItems, HistoryModels, SymbolCloses } from '../src/panel/visualModels';
import { DEFAULT_VISUALS, VisualId, VisualItem, VISUALS } from '../src/panel/visuals';
import { marketGroup, nativeCurrency, PortfolioGroup, symbolKey } from '../src/symbols';
import { buildPinStatusModel, buildStatusBarModel, StatusBarModel } from '../src/statusBarModel';
import { buildHistorySeries, buildIntradaySeries } from '../src/portfolio/history';
import { DEFAULT_SETTINGS, Settings } from '../src/settings';
import { ChartRange, CHART_RANGES, COINS, DailyClose, ExtendedQuote, Holding, INDICES, IntradayPoint, Quote } from '../src/types';
import { SAMPLES } from '../test/importSamples';

const NOW = Date.UTC(2026, 9, 23, 10, 32, 11);
const TODAY = '2026-10-23';

// Some were imported from a broker file, which the holdings table shows below the symbol; the others were typed by hand.
const ZERODHA = { broker: 'Zerodha' };
const INDIVIDUAL = { broker: 'Fidelity', account: '…8761 Individual' };
const ROTH = { broker: 'Fidelity', account: '…8762 ROTH IRA' };

const HOLDINGS: Holding[] = [
  { id: 'h1', symbol: 'RELIANCE', market: 'NSE', quantity: 25, buyPrice: 1180.5, buyDate: '2026-03-02', source: ZERODHA },
  { id: 'h2', symbol: 'TCS', market: 'NSE', quantity: 12, buyPrice: 3890, source: ZERODHA },
  { id: 'h3', symbol: 'HDFCBANK', market: 'BSE', quantity: 40, buyPrice: 1710.25 },
  { id: 'h4', symbol: 'AAPL', market: 'US', quantity: 8, buyPrice: 172.4, source: INDIVIDUAL },
  { id: 'h5', symbol: 'NVDA', market: 'US', quantity: 3.5, buyPrice: 118.9, buyDate: '2026-10-05', source: ROTH },
  { id: 'h6', symbol: 'TSLA', market: 'US', quantity: 5, buyPrice: 265 },
  { id: 'h7', symbol: 'BTC', market: 'CRYPTO', quantity: 0.0425, buyPrice: 61250 },
  { id: 'h8', symbol: 'DOGE', market: 'CRYPTO', quantity: 12000, buyPrice: 0.094 },
];

// symbol -> [price, prevClose]
const PRICES: Record<string, [number, number]> = {
  RELIANCE: [1324.8, 1311.2],
  TCS: [3702.45, 3731.9],
  HDFCBANK: [1789.6, 1781.15],
  AAPL: [231.4, 229.85],
  NVDA: [141.27, 138.02],
  TSLA: [243.1, 251.6],
  BTC: [67420.5, 66810],
  DOGE: [0.1325, 0.1291],
};

const INDEX_PRICES: Record<string, [number, number]> = {
  '^NSEI': [24832.65, 24710.3],
  '^BSESN': [81420.1, 81012.55],
  '^NSEBANK': [52410.8, 52590.2],
  '^GSPC': [5821.22, 5844.5],
  '^DJI': [42310.9, 42250.1],
  '^IXIC': [18420.75, 18510.4],
};

const COIN_PRICES: Record<string, [number, number]> = {
  'BTC-USD': [67420.5, 66810],
  'ETH-USD': [2612.34, 2655.1],
  'SOL-USD': [172.88, 168.4],
  'BNB-USD': [598.2, 597.65],
  'XRP-USD': [0.5231, 0.5412],
};

function quote(symbol: string, price: number, prev: number, currency: 'INR' | 'USD'): Quote {
  const change = price - prev;
  return { symbol, price, prevClose: prev, change, changePercent: (change / prev) * 100, currency, source: 'yahoo', time: NOW };
}

function fetched(holdings: Holding[], extra: Partial<FetchedData> = {}): FetchedData {
  const quotes = new Map<string, Quote>();
  for (const h of holdings) {
    const p = PRICES[h.symbol];
    quotes.set(h.id, quote(h.symbol, p[0], p[1], h.market === 'NSE' || h.market === 'BSE' ? 'INR' : 'USD'));
  }
  return {
    quotes,
    quoteErrors: new Map(),
    fx: { rate: 84.2, stale: false },
    indices: INDICES.map((index) => ({
      index,
      quote: quote(index.symbol, INDEX_PRICES[index.symbol][0], INDEX_PRICES[index.symbol][1], index.region === 'India' ? 'INR' : 'USD'),
    })),
    coins: COINS.map((index) => ({ index, quote: quote(index.symbol, COIN_PRICES[index.symbol][0], COIN_PRICES[index.symbol][1], 'USD') })),
    lastUpdated: NOW,
    ...extra,
  };
}

/** Days of mock daily closes: enough for the three-month visuals. */
const HISTORY_DAYS = 95;

// Deterministic pseudo random walk.
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function isoDay(offset: number): string {
  const d = new Date(`${TODAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

function closesFor(h: Holding, seed: number): DailyClose[] {
  const [last] = PRICES[h.symbol];
  const rand = rng(seed);
  const out: DailyClose[] = [];
  // Walk backwards from the live price so the series ends exactly where the quote is.
  let price = last;
  for (let i = 0; i >= -(HISTORY_DAYS - 1); i--) {
    const date = isoDay(i);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    const weekend = dow === 0 || dow === 6;
    if (!weekend || h.market === 'CRYPTO') out.unshift({ date, close: price }); // stocks skip weekends (forward-filled)
    price = price / (1 + (rand() - 0.47) * 0.02);
  }
  return out;
}

/** 15-minute bars for the last ~5 days ending at NOW: stocks only inside a rough session window, crypto around the clock. */
function intradayFor(h: Holding, seed: number): IntradayPoint[] {
  const [last] = PRICES[h.symbol];
  const rand = rng(seed);
  const STEP = 15 * 60 * 1000;
  const end = Math.floor(NOW / STEP) * STEP;
  const out: IntradayPoint[] = [];
  let price = last;
  for (let t = end; t > end - 5 * 24 * 60 * 60 * 1000; t -= STEP) {
    const d = new Date(t);
    const dow = d.getUTCDay();
    const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
    // NSE/BSE ~03:45-10:00 UTC, US ~13:30-20:00 UTC, weekdays only.
    const inSession =
      h.market === 'CRYPTO' ||
      (dow >= 1 && dow <= 5 && (h.market === 'US' ? minutes >= 13 * 60 + 30 && minutes <= 20 * 60 : minutes >= 3 * 60 + 45 && minutes <= 10 * 60));
    if (inSession) out.unshift({ t, close: price });
    price = price / (1 + (rand() - 0.49) * 0.004);
  }
  return out;
}

function fxIntraday(): IntradayPoint[] {
  const rand = rng(99);
  const STEP = 15 * 60 * 1000;
  const end = Math.floor(NOW / STEP) * STEP;
  const out: IntradayPoint[] = [];
  let rate = 84.2;
  for (let t = end; t > end - 5 * 24 * 60 * 60 * 1000; t -= STEP) {
    out.unshift({ t, close: rate });
    rate = rate / (1 + (rand() - 0.5) * 0.0006);
  }
  return out;
}

function history(holdings: Holding[], settings: Settings, range: ChartRange, errors: string[] = []): HistorySeries {
  if (range === '1D') {
    const items = holdings.map((holding, i) => ({ holding, points: intradayFor(holding, 21 + i * 17) }));
    return {
      range,
      baseCurrency: settings.baseCurrency,
      hideAmounts: settings.hideAmounts,
      points: buildIntradaySeries(items, { base: settings.baseCurrency, usdInr: 84.2, fxSeries: fxIntraday(), now: NOW, dateOf: (ms) => new Date(ms).toISOString().slice(0, 10) }),
      errors,
    };
  }
  const items = holdings.map((holding, i) => ({ holding, closes: closesFor(holding, 7 + i * 13) }));
  return {
    range,
    baseCurrency: settings.baseCurrency,
    hideAmounts: settings.hideAmounts,
    points: buildHistorySeries(items, { base: settings.baseCurrency, usdInr: 84.2, today: TODAY, days: range === '15D' ? 15 : 30 }),
    errors,
  };
}

type ChartByRange = Partial<Record<ChartRange, ReturnType<typeof buildChartModel> | null>>;

/** What the (mock) status bar shows: the main item, plus the text of every pinnable ticker keyed by pinKey. */
interface StatusBarMock {
  main: StatusBarModel;
  /** Pins that start out pinned, in order. */
  pinned: string[];
  /** Status bar text for every holding / index pin key. */
  pinItems: Record<string, StatusBarModel>;
}

interface ViewData {
  model: PanelModel;
  /** Per range: null = still loading; undefined/absent = no chart (empty state). */
  charts: ChartByRange;
  /** An item for every visual, so the preview can show any layout (none in the empty state). model.visuals has the default one. */
  visuals: Record<VisualId, VisualItem>;
}

/** Every visual of one view, built by the same builders the extension uses (all undefined history = loading). */
function visualsFor(snap: PortfolioSnapshot, group: PortfolioGroup, loading: boolean): Record<VisualId, VisualItem> {
  const rows = snap.holdings.filter((r) => marketGroup(r.holding.market) === group);
  if (rows.length === 0) return {} as Record<VisualId, VisualItem>;
  const holdings = rows.map((r) => r.holding);
  const closes = new Map<string, SymbolCloses>(holdings.map((h, i) => [symbolKey(h), { closes: closesFor(h, 7 + i * 13), span: '3mo' }]));
  const base = snap.baseCurrency;
  const hideAmounts = snap.hideAmounts;
  const context = { group, rows, base, hideAmounts, fxRate: snap.fxRate, quotesLoading: loading };
  const models = loading ? undefined : new HistoryModels({ group, holdings, base, hideAmounts, history: { closes, usdInr: 84.2, errors: [] } });
  const items = buildVisualItems(VISUALS.map((v) => v.id), context, models, true);
  return Object.fromEntries(items.map((item) => [item.id, item])) as Record<VisualId, VisualItem>;
}

interface Variant {
  statusBar: StatusBarMock;
  /** One entry per portfolio view (the Stocks / Crypto switcher). */
  views: Record<'stocks' | 'crypto', ViewData>;
  /** The Heatmap view's model for every source (the TradingView widget itself is loaded live by the preview page). */
  heatmap: Record<string, PanelModel>;
}

function variant(holdings: Holding[], settings: Partial<Settings>, opts: { data?: Partial<FetchedData>; loading?: boolean; errors?: string[] } = {}): Variant {
  const st: Settings = { ...DEFAULT_SETTINGS, ...settings };
  const data = fetched(holdings, opts.data);
  data.pinnedMarkets = [...data.indices, ...(data.coins ?? [])];
  const candidates: Pin[] = [holdingPin('NSE', 'RELIANCE'), holdingPin('CRYPTO', 'BTC'), { kind: 'market', symbol: '^NSEI' }];
  const initial = candidates.filter(
    (p) => p.kind === 'market' || holdings.some((h) => pinKey(holdingPin(h.market, h.symbol)) === pinKey(p)),
  );
  const snap = buildSnapshot(holdings, data, st, opts.loading ?? false, initial);
  const everything: Pin[] = [
    ...holdings.map((h) => holdingPin(h.market, h.symbol)),
    ...[...INDICES, ...COINS].map((i): Pin => ({ kind: 'market', symbol: i.symbol })),
  ];
  const pinItems: Record<string, StatusBarModel> = {};
  for (const item of buildSnapshot(holdings, data, st, false, everything).pins) pinItems[item.key] = buildPinStatusModel(item);
  const statusBar: StatusBarMock = { main: buildStatusBarModel(snap), pinned: initial.map(pinKey), pinItems };

  const views = {} as Record<'stocks' | 'crypto', ViewData>;
  for (const view of PANEL_VIEWS as readonly PanelView[]) {
    if (view === 'heatmap') continue;
    const visuals = visualsFor(snap, view as PortfolioGroup, opts.loading ?? false);
    const inView = holdings.filter((h) => marketGroup(h.market) === view);
    const layout = DEFAULT_VISUALS;
    const items = inView.length > 0 ? layout.map((id) => visuals[id]) : [];
    const model = buildPanelModel(snap, { formatTime: () => '10:32:11 AM', view, now: NOW, visuals: { layout, items } });
    if (inView.length === 0) views[view] = { model, charts: {}, visuals };
    else if (opts.loading) views[view] = { model, charts: { '1D': null, '15D': null, '30D': null }, visuals };
    else {
      const charts: ChartByRange = {};
      for (const r of CHART_RANGES) charts[r] = buildChartModel(history(inView, st, r, opts.errors), historyKey(snap, r, viewGroup(view)), { timeZone: 'Asia/Kolkata' });
      views[view] = { model, charts, visuals };
    }
  }
  const heatmap: Record<string, PanelModel> = {};
  for (const src of HEATMAP_SOURCES) {
    heatmap[src.id] = buildPanelModel(snap, { formatTime: () => '10:32:11 AM', view: 'heatmap', heatmapSource: src.id, now: NOW, visuals: { layout: DEFAULT_VISUALS, items: [] } });
  }
  return { statusBar, views, heatmap };
}

/** Friday 06:32 ET, so the US market is in pre-market: readings for AAPL and TSLA, none yet for NVDA (it shows a dash). */
function extendedData(): Partial<FetchedData> {
  const reading = (symbol: string, price: number, reference: number): ExtendedQuote => ({
    symbol,
    session: 'pre',
    price,
    reference,
    change: price - reference,
    changePercent: ((price - reference) / reference) * 100,
    currency: 'USD',
    time: NOW - 4 * 60 * 1000,
    sessionDate: '2026-10-23',
  });
  return {
    extended: {
      quotes: new Map([
        ['h4', reading('AAPL', 232.18, 231.4)],
        ['h6', reading('TSLA', 239.75, 243.1)],
      ]),
      fetching: false,
      fetchedAt: NOW,
      phase: 'pre',
      errors: [],
    },
  };
}

const errorData = (): Partial<FetchedData> => {
  const base = fetched(HOLDINGS);
  base.quoteErrors.set('h6', 'Yahoo Finance: HTTP 429 (rate limited)');
  base.indices[1] = { index: INDICES[1], error: 'No data returned for ^BSESN' };
  base.coins![1] = { index: COINS[1], error: 'HTTP 429 (rate limited)' };
  return { quotes: base.quotes, quoteErrors: base.quoteErrors, indices: base.indices, coins: base.coins, finnhubIssue: 'Finnhub rate limit reached; using Yahoo Finance instead.' };
};

const variants: Record<string, Variant> = {
  shown: variant(HOLDINGS, { hideAmounts: false, baseCurrency: 'INR' }),
  hidden: variant(HOLDINGS, { hideAmounts: true, baseCurrency: 'INR' }),
  extended: variant(HOLDINGS, { hideAmounts: false, baseCurrency: 'INR', extendedHours: true }, { data: extendedData() }),
  extendedHidden: variant(HOLDINGS, { hideAmounts: true, baseCurrency: 'INR', extendedHours: true }, { data: extendedData() }),
  usd: variant(HOLDINGS, { hideAmounts: false, baseCurrency: 'USD' }),
  errors: variant(HOLDINGS, { hideAmounts: false, baseCurrency: 'INR' }, { data: errorData(), errors: ['US:TSLA: HTTP 429'] }),
  loading: variant(HOLDINGS, {}, { loading: true, data: { quotes: new Map(), lastUpdated: undefined, indices: [], coins: [] } }),
  empty: variant([], {}),
};

/** The import screen, with amounts shown and hidden: as it opens, and the review of an invented Fidelity file. */
interface ImportScreens {
  shown: { start: ImportModel; review: ImportModel };
  hidden: { start: ImportModel; review: ImportModel };
}

/** What the stocks of the sample file are called, so that the mock lookups can be compared with it. */
const SAMPLE_NAMES: Record<string, string> = { NVDA: 'NVIDIA CORPORATION', FXAIX: 'FIDELITY 500 INDEX FUND' };

/** Made by the real import: only the file dialog and the price lookups are stand-ins. */
async function importScreens(): Promise<ImportScreens> {
  const { fileName, bytes } = SAMPLES.fidelity;
  let reviewed: () => void = () => {};
  const session: ImportSession = new ImportSession(
    {
      store: { list: () => HOLDINGS, applyImport: () => Promise.reject(new Error('not in the preview')), undoImport: () => Promise.resolve(false) },
      lookups: {
        quote: (ref) => Promise.resolve({ ...quote(ref.symbol, 100, 99, nativeCurrency(ref.market)), name: SAMPLE_NAMES[ref.symbol], time: 0 }),
        findIsin: () => Promise.resolve(undefined),
      },
      dialogs: {
        pickFile: () => Promise.resolve({ name: fileName, size: bytes.length, read: () => Promise.resolve(bytes) }),
        confirm: () => Promise.resolve(false),
        notify: () => Promise.resolve(false),
      },
    },
    { onChange: () => session.state.step === 'review' && reviewed(), onEnd: () => {} },
  );
  const models = () => ({ shown: buildImportModel(session, { hideAmounts: false }), hidden: buildImportModel(session, { hideAmounts: true }) });
  const start = models();
  await new Promise<void>((resolve) => {
    reviewed = resolve;
    session.act({ action: 'choose' });
  });
  const review = models();
  return { shown: { start: start.shown, review: review.shown }, hidden: { start: start.hidden, review: review.hidden } };
}

void importScreens().then((screens) => {
  const out =
    `/* GENERATED by dev/generate-preview-data.ts (npm run preview:data). Do not edit. */\nwindow.STONKS_MOCK = ${JSON.stringify(variants)};\n` +
    `window.STONKS_IMPORT_MOCK = ${JSON.stringify(screens)};\n`;
  const target = path.join(__dirname, '..', '..', 'dev', 'preview-data.js');
  fs.writeFileSync(target, out);
  console.log(`wrote ${target} (${out.length} bytes, views: ${PANEL_VIEWS.join(', ')} (heatmap sources: ${HEATMAP_SOURCES.map((x) => x.id).join(', ')}), variants: ${Object.keys(variants).join(', ')})`);
});
