/**
 * Decides what the visuals on screen need and fetches no more than that. VS Code agnostic: the panel tells it what is
 * showing (update) and asks for the items to post (items); history arrives through the injected loader.
 *
 * - History is loaded only while the panel is visible on a view with holdings and the layout holds a visual that needs
 *   it, with the smallest span that serves the layout. Good data alone starts no timer.
 * - Data in hand is kept while it covers the demand and reloaded when a refresh finds it an hour old. Failures are
 *   retried after 5 minutes, then 10, 20, 40 and every hour while the same symbols keep failing (Yahoo has no history
 *   for some), or at once when the user refreshes. As no refresh comes while the markets are closed, a one-shot timer
 *   sees to that, armed only while there is a failure to retry for what is on screen. A retry loads the whole view: the
 *   market service answers for the symbols that worked, but asks for those again too once its copy is an hour old.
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
/** The first retry of a failure; the delay doubles with every retry that fails the same way, up to VISUALS_REFRESH_MS. */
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
  /** The snapshot they were taken from. */
  snapshot: PortfolioSnapshot;
  /** The load was a retry: the data in hand had failures and their delay was over. */
  retry: boolean;
}

interface Held extends Coverage {
  id: number;
  closes: Map<string, SymbolCloses>;
  usdInr?: number;
  errors: string[];
  loadedAt: number;
  /** Symbols the load left out: no closes and no error, as they were no longer held when it was made. */
  skipped: ReadonlySet<string>;
}

/** The symbols that fail, and how many retries in a row have not changed that. */
interface Streak {
  failing: string;
  retries: number;
}

interface Pending extends Coverage {
  done: Promise<void>;
}

const covers = (have: Coverage, want: VisualsDemand, symbols: readonly string[]): boolean =>
  have.group === want.group && (have.span === '3mo' || want.span === '1mo') && symbols.every((s) => have.symbols.has(s));

/**
 * Whether the data in hand serves. A symbol the load left out is not covered: if it is held after all (removed and
 * added again), it has to be loaded. Only not for the very snapshot the load was made for, which is out of date then:
 * the same load would come back the same, over and over. The next snapshot tells whether the symbol is held.
 */
const serves = (held: Held, want: VisualsDemand, symbols: readonly string[], snapshot: PortfolioSnapshot): boolean =>
  covers(held, want, symbols) && (snapshot === held.snapshot || !symbols.some((s) => held.skipped.has(s)));

/** "NSE:TCS" of "NSE:TCS: HTTP 500". */
const errorLabel = (error: string): string => error.split(': ', 1)[0];

/**
 * Those of `symbols` that failed, so loading again could bring something; '' if none. A missing USDINR rate does not
 * count: the models use the live rate then, which the controller keeps retrying. Neither does a symbol no longer held.
 */
const failing = (errors: readonly string[], symbols: Iterable<string>): string => {
  const failed = new Set(errors.map(errorLabel));
  return [...symbols].filter((s) => failed.has(s)).sort().join();
};

/**
 * The panel warning for the visuals' history failures. On a daily chart range the chart has closes of its own and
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
  private memo?: { key: string; models: HistoryModels };
  private readonly streaks = new Map<PortfolioGroup, Streak>();
  /** Bumped to disown the load in flight. */
  private seq = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private loads = 0;
  private readonly now: () => number;

  constructor(private readonly opts: VisualsDataOptions) {
    this.now = opts.now ?? Date.now;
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
    this.streaks.clear();
  }

  /** Brings loading in line with what is on screen. Call on every change of it and on every refresh cycle. */
  update(input: VisualsInput): void {
    this.disarm();
    const group = viewGroup(input.view);
    const span = historySpanFor(input.layout);
    const symbols = group ? this.symbols(input.snapshot, group) : [];
    // Nothing needs history at all: let it go. A hidden panel or the Heatmap view only stops loading.
    if (!span || (group && symbols.length === 0)) return this.reset();
    if (!group || !input.visible) return this.cancel();
    const want = { group, span };
    const held = this.held && serves(this.held, want, symbols, input.snapshot) ? this.held : undefined;
    const age = held ? this.now() - held.loadedAt : 0;
    const failed = held !== undefined && failing(held.errors, symbols) !== '';
    const retry = failed && age >= this.retryDelay(held, symbols);
    const byUser = failed && input.snapshot.manualRefreshes !== held.snapshot.manualRefreshes;
    if (held && age < VISUALS_REFRESH_MS && !retry && !byUser) {
      this.cancel(); // what is in hand serves, so a load still running is for more than is wanted now
      if (failed) this.armRetry(held, symbols);
      return;
    }
    // A load that also asks for a symbol no longer held is started afresh: that symbol is skipped if its request is not
    // out yet, and the market service shares or has cached the others.
    if (this.pending && covers(this.pending, want, symbols) && this.pending.symbols.size === symbols.length) return;
    this.start({ ...want, symbols: new Set(symbols), snapshot: input.snapshot, retry });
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
    const held = span && this.held && serves(this.held, { group, span: '1mo' }, symbols, s) ? this.held : undefined;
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

  /** How long after a failed load to try again. */
  private retryDelay(held: Held, symbols: readonly string[]): number {
    const streak = this.streaks.get(held.group);
    if (!streak || streak.failing !== failing(held.errors, symbols)) return VISUALS_RETRY_MS;
    return Math.min(VISUALS_REFRESH_MS, VISUALS_RETRY_MS * 2 ** streak.retries);
  }

  /** Asks for an update when the failures in `held` may be retried. That update starts the load, or arms this again. */
  private armRetry(held: Held, symbols: readonly string[]): void {
    const delay = Math.max(MIN_SLEEP_MS, held.loadedAt + this.retryDelay(held, symbols) - this.now());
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

  private start(coverage: Coverage): void {
    this.cancel();
    const seq = ++this.seq;
    const isCurrent = () => seq === this.seq;
    const done = new Promise<DailyHistory>((resolve) => resolve(this.opts.load(coverage.group, coverage.span, isCurrent)))
      .catch((e): DailyHistory => ({ holdings: [], closes: new Map(), errors: [...coverage.symbols].map((s) => `${s}: ${errorMessage(e)}`) }))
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
    const failed = new Set(result.errors.map(errorLabel));
    const skipped = new Set<string>();
    for (const symbol of coverage.symbols) {
      const fresh = result.closes.get(symbol);
      if (!fresh && !failed.has(symbol)) skipped.add(symbol);
      // A symbol that failed this time keeps the series it had, with the span that series was loaded with.
      const series = fresh ? { closes: fresh, span: coverage.span } : previous?.get(symbol);
      if (series) closes.set(symbol, series);
    }
    this.countFailures(coverage, failing(result.errors, coverage.symbols));
    this.held = { ...coverage, id: ++this.loads, closes, usdInr: result.usdInr, errors: result.errors, loadedAt: this.now(), skipped };
    this.memo = undefined;
  }

  /** Only a retry that changed nothing lengthens the wait; a load made for any other reason leaves it as it is. */
  private countFailures({ group, retry }: Coverage, now: string): void {
    const before = this.streaks.get(group);
    if (!now) this.streaks.delete(group);
    else if (before?.failing !== now) this.streaks.set(group, { failing: now, retries: 0 });
    else if (retry) before.retries++;
  }
}
