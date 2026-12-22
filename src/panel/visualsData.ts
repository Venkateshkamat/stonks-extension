/**
 * Decides what the visuals on screen need and fetches no more than that. VS Code agnostic: the panel tells it what is
 * showing (update) and asks for the items to post (items); history arrives through the injected loader.
 *
 * - History is loaded only while the panel is visible on a view with holdings and the layout holds a visual that needs
 *   it, with the smallest span that serves the layout. Good data is never reloaded on a timer.
 * - Data in hand is kept while it covers the demand and reloaded when a refresh finds it an hour old. Failures are
 *   retried every 5 minutes, or at once when the user refreshes. As no refresh comes while the markets are closed, a
 *   one-shot timer sees to that, armed only while there is a failure to retry for what is on screen.
 * - History-based models are computed once per load; quote-based ones once per snapshot.
 */
import { DailyHistory, PortfolioSnapshot } from '../portfolio/controller';
import { marketGroup, PortfolioGroup, symbolKey } from '../symbols';
import { ChartRange, HistorySpan } from '../types';
import { errorMessage } from '../util/async';
import { buildVisualItems, HistoryModels, SymbolCloses, VisualsContext } from './visualModels';
import { ChartModel } from './chartModel';
import { PanelView, viewGroup } from './views';
import { historySpanFor, VisualId, VisualItem } from './visuals';

export const VISUALS_REFRESH_MS = 60 * 60 * 1000;
export const VISUALS_RETRY_MS = 5 * 60 * 1000;
/** The retry timer never sleeps less than this. */
const MIN_SLEEP_MS = 1000;
/** A warning names at most this many failures. */
const MAX_NAMED_FAILURES = 5;

/** `isCurrent` turns false once the result is no longer wanted, so requests not yet made can be skipped. */
export type HistoryLoader = (group: PortfolioGroup, span: HistorySpan, isCurrent: () => boolean) => Promise<DailyHistory>;

export interface VisualsDataOptions {
  load: HistoryLoader;
  /** A load has finished, or a failed one is due again: call update() and post the items. */
  onChange?: () => void;
  now?: () => number;
}

/** What is on screen. */
export interface VisualsInput {
  snapshot: PortfolioSnapshot;
  view: PanelView;
  layout: readonly VisualId[];
  /** The panel is open and visible. */
  visible: boolean;
}

export interface VisualsDemand {
  group: PortfolioGroup;
  span: HistorySpan;
}

interface Coverage extends VisualsDemand {
  /** The symbols the load was made for. */
  symbols: ReadonlySet<string>;
  /** PortfolioSnapshot.manualRefreshes when the load was started. */
  manualRefreshes: number;
}

interface Held extends Coverage {
  id: number;
  closes: Map<string, SymbolCloses>;
  usdInr?: number;
  errors: string[];
  loadedAt: number;
}

interface Pending extends Coverage {
  done: Promise<void>;
}

const covers = (have: Coverage, want: VisualsDemand, symbols: readonly string[]): boolean =>
  have.group === want.group && (have.span === '3mo' || want.span === '1mo') && symbols.every((s) => have.symbols.has(s));

/** "NSE:TCS" of "NSE:TCS: HTTP 500". */
const errorLabel = (error: string): string => error.split(': ', 1)[0];

/**
 * Whether loading again could bring something for `symbols`. A missing USDINR rate does not count: the models use the
 * live rate then, which the controller keeps retrying. Neither does a symbol that is no longer held.
 */
const hasFailures = (have: Held, symbols: readonly string[]): boolean =>
  have.errors.map(errorLabel).some((label) => label !== 'USDINR' && (symbols.includes(label) || !have.symbols.has(label)));

/**
 * The panel warning for the visuals' history failures. On a daily chart range the chart asks for the same closes and
 * lists its own failures below itself, so symbols it names (or will, once loaded) are not reported a second time.
 * `chart` is the chart of what is on screen, undefined while it loads.
 */
export function historyWarnings(errors: readonly string[], range: ChartRange, chart?: ChartModel): string[] {
  let left = errors;
  if (range !== '1D') {
    const named = new Set(chart?.errors.map(errorLabel));
    left = chart ? errors.filter((e) => !named.has(errorLabel(e))) : [];
  }
  if (left.length === 0) return [];
  const more = left.length - MAX_NAMED_FAILURES;
  return [`Price history unavailable for the visuals (${left.slice(0, MAX_NAMED_FAILURES).join('; ')}${more > 0 ? ` and ${more} more` : ''}).`];
}

export class VisualsData {
  private held?: Held;
  private pending?: Pending;
  private wanted?: VisualsDemand;
  private memo?: { key: string; models: HistoryModels };
  /** Bumped to disown the load in flight. */
  private seq = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private loads = 0;
  private readonly now: () => number;

  constructor(private readonly opts: VisualsDataOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** The history the screen needs right now (undefined = none). */
  get demand(): VisualsDemand | undefined {
    return this.wanted;
  }

  /** Resolves when no load is in flight. */
  async idle(): Promise<void> {
    while (this.pending) await this.pending.done;
  }

  /** Drops everything and ignores whatever is in flight. */
  reset(): void {
    this.disarm();
    this.cancel();
    this.held = undefined;
    this.memo = undefined;
    this.wanted = undefined;
  }

  /** Brings loading in line with what is on screen. Call on every change of it and on every refresh cycle. */
  update(input: VisualsInput): void {
    this.disarm();
    const group = viewGroup(input.view);
    const span = historySpanFor(input.layout);
    const symbols = group ? this.symbols(input.snapshot, group) : [];
    const manualRefreshes = input.snapshot.manualRefreshes;
    // Nothing needs history at all: let it go. A hidden panel or the Heatmap view only stops loading.
    if (!span || (group && symbols.length === 0)) return this.reset();
    if (!group || !input.visible) {
      this.cancel();
      this.wanted = undefined;
      return;
    }
    const want = (this.wanted = { group, span });
    const held = this.held;
    if (held && covers(held, want, symbols) && !this.due(held, symbols, manualRefreshes)) {
      this.cancel(); // what is in hand serves, so a load still running is for more than is wanted now
      if (hasFailures(held, symbols)) this.armRetry(held);
      return;
    }
    // A load that also asks for a symbol no longer held is started afresh: that symbol is skipped if its request is not
    // out yet, and the market service shares or has cached the others.
    if (this.pending && covers(this.pending, want, symbols) && this.pending.symbols.size === symbols.length) return;
    this.start(want, symbols, manualRefreshes);
  }

  /**
   * The items to post, in layout order, and the history failures behind them ("NSE:TCS: HTTP 500"). Nothing is built
   * for a panel that is not on screen, the Heatmap view or an empty view.
   */
  items(input: VisualsInput): { items: VisualItem[]; errors: string[] } {
    const group = viewGroup(input.view);
    const s = input.snapshot;
    const rows = group ? s.holdings.filter((r) => marketGroup(r.holding.market) === group) : [];
    if (!input.visible || !group || rows.length === 0 || input.layout.length === 0) return { items: [], errors: [] };
    const context: VisualsContext = {
      group,
      rows,
      base: s.baseCurrency,
      hideAmounts: s.hideAmounts,
      fxRate: s.fxRate,
      quotesLoading: s.loading || s.lastUpdated === undefined,
    };
    const span = historySpanFor(input.layout);
    const symbols = this.symbols(s, group);
    const held = span && this.held && covers(this.held, { group, span: '1mo' }, symbols) ? this.held : undefined;
    const models = held ? this.models(held, context) : undefined;
    // Only for symbols still held. A missing USDINR rate is left out: the snapshot has its own warning for that.
    const errors = (held?.errors ?? []).filter((e) => symbols.includes(errorLabel(e)));
    return { items: buildVisualItems(input.layout, context, models, held?.span === '3mo'), errors };
  }

  // ---- internals ----

  private symbols(s: PortfolioSnapshot, group: PortfolioGroup): string[] {
    return [...new Set(s.holdings.filter((r) => marketGroup(r.holding.market) === group).map((r) => symbolKey(r.holding)))];
  }

  private models(held: Held, c: VisualsContext): HistoryModels {
    const holdings = c.rows.map((r) => r.holding);
    const key = JSON.stringify([
      held.id,
      c.base,
      c.hideAmounts,
      held.usdInr === undefined ? (c.fxRate ?? null) : null, // the live rate matters only when the load brought none
      holdings.map((h) => [h.id, h.symbol, h.market, h.quantity, h.buyPrice, h.buyDate ?? null]),
    ]);
    if (this.memo?.key !== key) {
      const history = { closes: held.closes, usdInr: held.usdInr, errors: held.errors, loadedAt: held.loadedAt };
      this.memo = { key, models: new HistoryModels({ group: c.group, holdings, base: c.base, hideAmounts: c.hideAmounts, fxRate: c.fxRate, history }) };
    }
    return this.memo.models;
  }

  /** An hour old, or failed and to be tried again: after a while, or at once if the user has refreshed since. */
  private due(held: Held, symbols: readonly string[], manualRefreshes: number): boolean {
    const age = this.now() - held.loadedAt;
    return age >= VISUALS_REFRESH_MS || (hasFailures(held, symbols) && (age >= VISUALS_RETRY_MS || manualRefreshes !== held.manualRefreshes));
  }

  /** Asks for an update when the failures in `held` may be retried. That update starts the load, or arms this again. */
  private armRetry(held: Held): void {
    const delay = Math.max(MIN_SLEEP_MS, held.loadedAt + VISUALS_RETRY_MS - this.now());
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.opts.onChange?.();
    }, delay);
    (this.retryTimer as { unref?: () => void }).unref?.();
  }

  private disarm(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private cancel(): void {
    if (!this.pending) return;
    this.pending = undefined;
    this.seq++;
  }

  private start(want: VisualsDemand, symbols: readonly string[], manualRefreshes: number): void {
    this.cancel();
    const seq = ++this.seq;
    const isCurrent = () => seq === this.seq;
    const coverage: Coverage = { ...want, symbols: new Set(symbols), manualRefreshes };
    const done = new Promise<DailyHistory>((resolve) => resolve(this.opts.load(want.group, want.span, isCurrent)))
      .catch((e): DailyHistory => ({ holdings: [], closes: new Map(), errors: [errorMessage(e)] }))
      .then((result) => {
        if (!isCurrent()) return;
        this.pending = undefined;
        this.apply(coverage, result);
        this.opts.onChange?.();
      })
      .catch((e) => console.error('[stonks] visuals update failed', e));
    this.pending = { ...coverage, done };
  }

  private apply(coverage: Coverage, result: DailyHistory): void {
    const previous = this.held?.group === coverage.group ? this.held.closes : undefined;
    const closes = new Map<string, SymbolCloses>();
    for (const symbol of coverage.symbols) {
      const fresh = result.closes.get(symbol);
      // A symbol that failed this time keeps the series it had, with the span that series was loaded with.
      const series = fresh ? { closes: fresh, span: coverage.span } : previous?.get(symbol);
      if (series) closes.set(symbol, series);
    }
    this.held = { ...coverage, id: ++this.loads, closes, usdInr: result.usdInr, errors: result.errors, loadedAt: this.now() };
    this.memo = undefined;
  }
}
