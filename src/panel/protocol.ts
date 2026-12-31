import { randomInt } from 'crypto';
import { ChartModel } from './chartModel';
import { COLUMN_FIELDS, ColumnField, ImportAction } from '../import/session';
import { ImportMode } from '../import/types';
import { MAX_BROKER_LENGTH } from '../portfolio/store';
import { ChartRange, Currency, isChartRange, Market, MARKETS } from '../types';
import { PortfolioGroup } from '../symbols';
import { isHeatmapSource, isPanelView, PanelView } from './views';
import { sanitizeVisuals, VisualId, VISUALS } from './visuals';
import { parsePinKey } from '../portfolio/pins';
import { ImportModel } from './importModel';
import { PanelModel } from './model';

/** Extension -> webview. */
export type ToWebview =
  | { type: 'state'; model: PanelModel }
  /** chart: null means "loading". */
  | { type: 'history'; chart: ChartModel | null }
  /** The import screen; null = there is no import, show the portfolio. */
  | { type: 'import'; model: ImportModel | null };

/** Webview -> extension. */
export type FromWebview =
  | { type: 'ready' }
  /** Webview health report: whether Chart.js loaded, whether a chart is drawn and how many holding rows are shown. */
  | {
      type: 'diag';
      chartLib: boolean;
      chartRendered: boolean;
      holdingRows: number;
      currencyButtons: number;
      rangeButtons: number;
      pinButtons: number;
      /** Buttons in the Stocks | Crypto | Heatmap switcher (3 when rendered). */
      viewButtons: number;
      /** The view the webview is showing ('' until the first state arrives). */
      view: string;
      /** Pre/after-market buttons in the header (1 when shown) and pre/after-market columns in the holdings table (1 when shown). */
      extendedButtons: number;
      extendedColumns: number;
      /** Rows in the Markets table (indices or coins). */
      marketRows: number;
      /** Heatmap view: the widget container exists / TradingView's iframe was created / that iframe fired `load`. */
      heatmapContainer: boolean;
      heatmapIframe: boolean;
      heatmapLoaded: boolean;
      /** Heatmap view: the source the widget was mounted for ('' when none). */
      heatmapSource: string;
      /** `securitypolicyviolation` events seen in the webview, as "directive blockedURI" (capped). */
      cspViolations: string[];
      /** Ids of the visual cards drawn. */
      visuals: string[];
      /** The step of the import on screen ('' when there is none). */
      importStep: string;
    }
  /** An uncaught error or unhandled rejection inside the webview. */
  | { type: 'error'; message: string }
  | { type: 'action'; action: 'refresh' | 'toggleHide' }
  /** The header's Pre/after-market button: fetch US pre-market and after-hours prices now. */
  | { type: 'fetchExtendedHours' }
  /** Add holding; `group` (the current view) narrows the market choice, crypto pre-selects CRYPTO. */
  | { type: 'action'; action: 'add'; group?: PortfolioGroup }
  /** Stocks | Crypto | Heatmap switcher. */
  | { type: 'setView'; view: PanelView }
  /** Heatmap source selector (S&P 500, Nasdaq 100, ...). */
  | { type: 'setHeatmapSource'; source: string }
  /** Base-currency toggle in the panel header. */
  | { type: 'setCurrency'; currency: Currency }
  /** Chart range selector (1D | 15D | 30D). */
  | { type: 'setRange'; range: ChartRange }
  /** Pin / unpin button on a holding or market row. `key` is a pinKey(). */
  | { type: 'togglePin'; key: string }
  /** The visual layout the user chose (added, removed or reordered). */
  | { type: 'setVisuals'; visuals: VisualId[] }
  | { type: 'action'; action: 'edit' | 'remove'; id: string }
  /** Opens the import screen. */
  | { type: 'startImport' }
  /** Something the user did on the import screen. */
  | { type: 'import'; import: ImportAction };

/** How much of a list from the webview is looked at (far more than there are visuals). */
const MAX_VISUALS_MESSAGE = 100;
const IMPORT_MODES: readonly ImportMode[] = ['replace-broker', 'replace-all', 'add'];

/** Validates an untrusted message from the webview. Returns undefined for anything unexpected. */
export function parseWebviewMessage(raw: unknown): FromWebview | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const m = raw as Record<string, unknown>;
  if (m.type === 'ready') return { type: 'ready' };
  if (m.type === 'diag') {
    const count = (v: unknown) => (typeof v === 'number' && v >= 0 ? v : 0);
    return {
      type: 'diag',
      chartLib: m.chartLib === true,
      chartRendered: m.chartRendered === true,
      holdingRows: count(m.holdingRows),
      currencyButtons: count(m.currencyButtons),
      rangeButtons: count(m.rangeButtons),
      pinButtons: count(m.pinButtons),
      viewButtons: count(m.viewButtons),
      view: typeof m.view === 'string' ? m.view.slice(0, 20) : '',
      extendedButtons: count(m.extendedButtons),
      extendedColumns: count(m.extendedColumns),
      marketRows: count(m.marketRows),
      heatmapContainer: m.heatmapContainer === true,
      heatmapIframe: m.heatmapIframe === true,
      heatmapLoaded: m.heatmapLoaded === true,
      heatmapSource: typeof m.heatmapSource === 'string' ? m.heatmapSource.slice(0, 40) : '',
      cspViolations: Array.isArray(m.cspViolations) ? m.cspViolations.filter((v): v is string => typeof v === 'string').slice(0, 10).map((v) => v.slice(0, 200)) : [],
      visuals: Array.isArray(m.visuals) ? (sanitizeVisuals(m.visuals.slice(0, MAX_VISUALS_MESSAGE)) ?? []).slice(0, VISUALS.length) : [],
      importStep: typeof m.importStep === 'string' ? m.importStep.slice(0, 20) : '',
    };
  }
  if (m.type === 'fetchExtendedHours') return { type: 'fetchExtendedHours' };
  if (m.type === 'setVisuals') {
    return Array.isArray(m.visuals) ? { type: 'setVisuals', visuals: sanitizeVisuals(m.visuals.slice(0, MAX_VISUALS_MESSAGE)) ?? [] } : undefined;
  }
  if (m.type === 'error') return { type: 'error', message: typeof m.message === 'string' ? m.message.slice(0, 500) : 'unknown error' };
  if (m.type === 'setCurrency') return m.currency === 'INR' || m.currency === 'USD' ? { type: 'setCurrency', currency: m.currency } : undefined;
  if (m.type === 'setHeatmapSource') return isHeatmapSource(m.source) ? { type: 'setHeatmapSource', source: m.source } : undefined;
  if (m.type === 'setView') return isPanelView(m.view) ? { type: 'setView', view: m.view } : undefined;
  if (m.type === 'setRange') return isChartRange(m.range) ? { type: 'setRange', range: m.range } : undefined;
  if (m.type === 'togglePin') return parsePinKey(m.key) ? { type: 'togglePin', key: m.key as string } : undefined;
  if (m.type === 'startImport') return { type: 'startImport' };
  if (m.type === 'import') {
    const action = parseImportAction(m.import);
    return action && { type: 'import', import: action };
  }
  if (m.type !== 'action') return undefined;
  switch (m.action) {
    case 'add':
      return m.group === 'stocks' || m.group === 'crypto' ? { type: 'action', action: 'add', group: m.group } : { type: 'action', action: 'add' };
    case 'refresh':
    case 'toggleHide':
      return { type: 'action', action: m.action };
    case 'edit':
    case 'remove':
      return typeof m.id === 'string' && m.id.length > 0 && m.id.length <= 200 ? { type: 'action', action: m.action, id: m.id } : undefined;
    default:
      return undefined;
  }
}

/** Whether a number is in range for the file is checked by the session, which knows the file. */
const isIndex = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function parseImportAction(raw: unknown): ImportAction | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { action, ...m } = raw as Record<string, unknown>;
  switch (action) {
    case 'choose':
    case 'cancel':
    case 'keep':
    case 'discard':
    case 'continue':
    case 'checkAgain':
      return { action };
    case 'import':
      return isIndex(m.rev) ? { action, rev: m.rev } : undefined;
    case 'row':
      return isIndex(m.row) && typeof m.on === 'boolean' ? { action, row: m.row, on: m.on } : undefined;
    case 'allRows':
      return typeof m.on === 'boolean' ? { action, on: m.on } : undefined;
    case 'mode':
      return IMPORT_MODES.includes(m.mode as ImportMode) ? { action, mode: m.mode as ImportMode } : undefined;
    case 'column':
      if (!COLUMN_FIELDS.includes(m.field as ColumnField)) return undefined;
      if (m.column === undefined || m.column === null) return { action, field: m.field as ColumnField };
      return isIndex(m.column) ? { action, field: m.field as ColumnField, column: m.column } : undefined;
    case 'sheet':
      return isIndex(m.sheet) ? { action, sheet: m.sheet } : undefined;
    case 'headerRow':
      return isIndex(m.row) || m.row === -1 ? { action, row: m.row } : undefined;
    case 'market':
      return MARKETS.includes(m.market as Market) ? { action, market: m.market as Market } : undefined;
    case 'broker':
      return typeof m.text === 'string' ? { action, text: m.text.slice(0, MAX_BROKER_LENGTH) } : undefined;
    default:
      return undefined;
  }
}

/** The only origins the webview may talk to besides itself: TradingView's widget loader script and its widget iframe. */
export const TRADINGVIEW_SCRIPT_SRC = 'https://s3.tradingview.com';
/** www.tradingview-widget.com hosts the widget; the loader falls back to s.tradingview.com if that frame is blocked. */
export const TRADINGVIEW_FRAME_SRC = ['https://www.tradingview-widget.com', 'https://s.tradingview.com'];

export interface HtmlOptions {
  cspSource: string;
  nonce: string;
  styleUri: string;
  visualsStyleUri: string;
  importStyleUri: string;
  chartUri: string;
  visualsUri: string;
  importUri: string;
  scriptUri: string;
}

/**
 * The webview document. Strict CSP: our own scripts are nonce'd, styles are local, no inline script/style, no
 * `connect-src`. The Heatmap view additionally needs TradingView's loader script (`script-src`) and its widget
 * iframe (`frame-src`); nothing else is opened up.
 */
export function buildHtml(o: HtmlOptions): string {
  const csp = [
    `default-src 'none'`,
    `style-src ${o.cspSource}`,
    `script-src 'nonce-${o.nonce}' ${TRADINGVIEW_SCRIPT_SRC}`,
    `frame-src ${TRADINGVIEW_FRAME_SRC.join(' ')}`,
    `img-src ${o.cspSource} data:`,
    `font-src ${o.cspSource}`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Stonks Portfolio</title>
<link rel="stylesheet" href="${o.styleUri}">
<link rel="stylesheet" href="${o.visualsStyleUri}">
<link rel="stylesheet" href="${o.importStyleUri}">
</head>
<body>
<div id="app"></div>
<script nonce="${o.nonce}" src="${o.chartUri}"></script>
<script nonce="${o.nonce}" src="${o.visualsUri}"></script>
<script nonce="${o.nonce}" src="${o.importUri}"></script>
<script nonce="${o.nonce}" src="${o.scriptUri}"></script>
</body>
</html>`;
}

const NONCE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export function makeNonce(random: (max: number) => number = randomInt): string {
  let s = '';
  for (let i = 0; i < 32; i++) s += NONCE_CHARS.charAt(random(NONCE_CHARS.length));
  return s;
}
