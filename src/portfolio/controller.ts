import { ChartRange, COINS, Currency, DailyClose, DEFAULT_CHART_RANGE, ExtendedQuote, findMarketDef, HistorySpan, Holding, IndexDef, INDICES, IntradayPoint, ProviderId, Quote } from '../types';
import { marketGroup, nativeCurrency, normalizeSymbol, PORTFOLIO_GROUPS, PortfolioGroup, symbolKey } from '../symbols';
import { errorMessage, mapSettled } from '../util/async';
import { Disposable, Emitter, Event } from '../util/emitter';
import { ALWAYS_FOCUSED, FocusSource } from '../util/focus';
import { IndexResult, MarketDataService, sourceLabel } from '../market/marketData';
import { dateOfDay, extendedTimingAt, ExtendedPhase, nextPreMarketStart } from '../market/extended';
import { MarketClock, MS_MIN, sessionAt } from '../market/hours';
import { QuoteCacheData, SharedQuoteCache } from '../market/quoteCache';
import { clockForIndex, clockForMarket, MAX_SLEEP_MS, nextDueAt, refreshIntervalMs } from '../market/schedule';
import { Settings, SettingsSource, StatusBarDuration, windowDays } from '../settings';
import { computeHoldingPnL, computeTotals, HoldingPnL, PortfolioTotals } from './calc';
import { buildHistorySeries, buildIntradaySeries, HistoryPoint, localDate } from './history';
import { buildPinItems, Pin, PinItem, PinStore } from './pins';
import { HoldingsStore } from './store';
import { boughtInWindow, computeWindowTotals, WindowTotals, windowStartDate } from './window';

export interface HoldingRow {
  holding: Holding;
  /** Present once a quote has been fetched for this holding. */
  quote?: Quote;
  /** Native-currency figures; present iff `quote` is. */
  pnl?: HoldingPnL;
  /** Set when the last quote fetch for this holding failed. */
  error?: string;
  /** The current pre-market / after-hours price (US holdings only; display only, never part of `pnl` or the totals). */
  extended?: ExtendedQuote;
}

/** State of the panel's pre-market / after-hours prices. */
export interface ExtendedHoursState {
  /** The `stonks.extendedHours` setting: fetched automatically while the panel is open. */
  enabled: boolean;
  /** A fetch (automatic or the panel's button) is in flight. */
  fetching: boolean;
  /** When the last successful fetch finished (epoch ms); undefined = none since the window opened. */
  fetchedAt?: number;
  /** What the US market is doing now: pre-market, the regular session, or after hours (which includes the night and the weekend). */
  phase: ExtendedPhase;
  /** Per-symbol failures of the last fetch, e.g. "AAPL: HTTP 429". */
  errors: string[];
}

/** The 15D / 30D status bar figure for a set of holdings. */
export interface WindowState {
  days: number;
  /** Undefined while the price history is still loading (`pending`), or when no holding could be counted. */
  totals?: WindowTotals;
  /** True while a holding the figure needs has no price history yet (loading, not failed). */
  pending: boolean;
}

/** Totals for one portfolio group (stocks or crypto), in the base currency. Only groups that have holdings are listed. */
export interface GroupSummary {
  group: PortfolioGroup;
  /** Number of holdings (lots) in the group. */
  holdings: number;
  /** Undefined while none of the group's holdings has a quote (or a needed FX rate). */
  totals?: PortfolioTotals;
  /** Change over the status bar's 15D / 30D window; present only while one of those is selected. */
  window?: WindowState;
}

export interface SnapshotError {
  scope: 'holding' | 'fx' | 'index' | 'finnhub';
  /** Holding id for scope 'holding'. */
  holdingId?: string;
  /** Human label, e.g. "NSE:RELIANCE" or "NIFTY 50". */
  label: string;
  message: string;
}

/** Everything the status bar and webview need to render, already computed. */
export interface PortfolioSnapshot {
  holdings: HoldingRow[];
  hasHoldings: boolean;
  /** Totals in `baseCurrency`; undefined when there are no priced holdings. */
  totals?: PortfolioTotals;
  /** Per-group totals (stocks = NSE/BSE/US, crypto), in `stocks`, `crypto` order; groups without holdings are omitted. */
  groups: GroupSummary[];
  /** Which change the status bar shows. */
  statusBarDuration: StatusBarDuration;
  /** Overall change over the status bar's 15D / 30D window; present only while one of those is selected. */
  window?: WindowState;
  /** Index quotes; empty unless indices were requested via setIncludeIndices(true). */
  indices: IndexResult[];
  /** Major-coin quotes; empty unless requested via setIncludeCoins(true) (the panel's Crypto view). */
  coins: IndexResult[];
  /** Pinned tickers resolved against the latest quotes, in pin order (status bar items). */
  pins: PinItem[];
  /** USD -> INR; undefined if never fetched / not needed. */
  fxRate?: number;
  fxStale: boolean;
  baseCurrency: Currency;
  hideAmounts: boolean;
  /** Epoch ms of the newest quote behind the figures (not "now": closed markets are not refreshed). */
  lastUpdated?: number;
  /** Stock markets with holdings that are closed at the moment, so the figures are last-close values. */
  closedMarkets: ClosedMarket[];
  /** True while a refresh is in flight. */
  loading: boolean;
  errors: SnapshotError[];
  /** Providers that supplied the holding quotes. */
  sources: ProviderId[];
  /** e.g. "Finnhub + Yahoo Finance". */
  dataSource: string;
  extendedHours: ExtendedHoursState;
  /** How many refreshes the user has asked for since the window opened; a new one also retries failed price history. */
  manualRefreshes: number;
}

export interface HistorySeries {
  range: ChartRange;
  baseCurrency: Currency;
  hideAmounts: boolean;
  /** Ascending by date (by time for the 1D range). Points hold both value and P/L %, so the UI can switch based on hideAmounts. */
  points: HistoryPoint[];
  errors: string[];
}

/** Daily closes for one group's holdings, loaded on demand for the panel's history visuals. */
export interface DailyHistory {
  /** The group's holdings (lots) the load was made for. */
  holdings: Holding[];
  /** Daily closes by symbolKey() ("NSE:RELIANCE"), shared by all lots of a symbol. Failed symbols are absent. */
  closes: Map<string, DailyClose[]>;
  /** Per-symbol (and USDINR) failures, e.g. "NSE:RELIANCE: HTTP 500". */
  errors: string[];
  /** USD -> INR; undefined if unknown (not needed for this group, or it could not be fetched). */
  usdInr?: number;
}

export type RefreshReason = 'start' | 'timer' | 'manual' | 'holdings' | 'settings' | 'key' | 'focus';

export interface FetchedData {
  quotes: Map<string, Quote>; // by holding id
  quoteErrors: Map<string, string>;
  fx?: { rate: number; stale: boolean };
  fxError?: string;
  indices: IndexResult[];
  /** Quotes for the major coins (only while the Crypto view is open). */
  coins?: IndexResult[];
  /** Quotes for pinned market rows (fetched even when the panel is closed). */
  pinnedMarkets?: IndexResult[];
  finnhubIssue?: string;
  lastUpdated?: number;
  /** Stock markets with holdings that are closed right now (their last close is what is shown). */
  closedMarkets?: ClosedMarket[];
  /** Daily history for the 15D / 30D status bar figure; only set while one of those is selected. */
  windowHistory?: WindowHistory;
  /** See PortfolioSnapshot.manualRefreshes. */
  manualRefreshes?: number;
  /** Pre-market / after-hours readings that are current, by holding id, and the fetch state. */
  extended?: { quotes: Map<string, ExtendedQuote>; fetching: boolean; fetchedAt?: number; phase: ExtendedPhase; errors: string[] };
}

/** Daily closes by holding id, the holdings whose history failed to load, and today's date (YYYY-MM-DD). */
export interface WindowHistory {
  closes: Map<string, DailyClose[]>;
  failed: Set<string>;
  today: string;
}

export type ClosedMarket = 'India' | 'US';

const FINNHUB_MESSAGES = {
  rejected: 'Finnhub API key was rejected; using Yahoo Finance instead.',
  'rate-limited': 'Finnhub rate limit reached; using Yahoo Finance instead.',
  error: 'Finnhub request failed; using Yahoo Finance instead.',
} as const;

export function holdingLabel(h: Holding): string {
  return `${h.market}:${h.symbol}`;
}

/** Pure: assemble a snapshot from holdings, fetched data and settings. */
export function buildSnapshot(
  holdings: readonly Holding[],
  data: FetchedData,
  settings: Settings,
  loading: boolean,
  pins: readonly Pin[] = [],
): PortfolioSnapshot {
  const rows: HoldingRow[] = holdings.map((holding) => {
    const quote = data.quotes.get(holding.id);
    return {
      holding,
      quote,
      pnl: quote ? computeHoldingPnL(holding, quote) : undefined,
      error: data.quoteErrors.get(holding.id),
      extended: data.extended?.quotes.get(holding.id),
    };
  });
  const priced = rows.filter((r) => r.pnl);
  const errors: SnapshotError[] = [];
  for (const r of rows) {
    if (r.error) errors.push({ scope: 'holding', holdingId: r.holding.id, label: holdingLabel(r.holding), message: r.error });
  }
  if (data.fxError && holdings.some((h) => nativeCurrency(h.market) !== settings.baseCurrency)) {
    errors.push({ scope: 'fx', label: 'USDINR', message: data.fxError });
  }
  for (const i of [...data.indices, ...(data.coins ?? [])]) if (i.error) errors.push({ scope: 'index', label: i.index.name, message: i.error });
  if (data.finnhubIssue) errors.push({ scope: 'finnhub', label: 'Finnhub', message: data.finnhubIssue });

  const sources = [...new Set(priced.map((r) => r.quote!.source))];
  const days = windowDays(settings.statusBarDuration);
  const windowOf = (subset: readonly HoldingRow[]): WindowState | undefined => {
    if (days === undefined) return undefined;
    const history = data.windowHistory ?? { closes: new Map<string, DailyClose[]>(), failed: new Set<string>(), today: localDate(Date.now()) };
    const start = windowStartDate(history.today, days);
    const pending = subset.some((r) => r.quote && !boughtInWindow(r.holding, start) && !history.closes.has(r.holding.id) && !history.failed.has(r.holding.id));
    if (pending) return { days, pending: true };
    const totals = computeWindowTotals(
      subset.map((r) => ({ holding: r.holding, quote: r.quote, closes: history.closes.get(r.holding.id) })),
      { base: settings.baseCurrency, usdInr: data.fx?.rate, days, today: history.today },
    );
    return { days, pending: false, totals: totals.counted > 0 ? totals : undefined };
  };
  return {
    holdings: rows,
    hasHoldings: holdings.length > 0,
    totals: priced.length > 0 ? computeTotals(rows, settings.baseCurrency, data.fx?.rate) : undefined,
    groups: PORTFOLIO_GROUPS.flatMap((group): GroupSummary[] => {
      const inGroup = rows.filter((r) => marketGroup(r.holding.market) === group);
      if (inGroup.length === 0) return [];
      const hasQuote = inGroup.some((r) => r.pnl);
      return [{ group, holdings: inGroup.length, totals: hasQuote ? computeTotals(inGroup, settings.baseCurrency, data.fx?.rate) : undefined, window: windowOf(inGroup) }];
    }),
    statusBarDuration: settings.statusBarDuration,
    window: windowOf(rows),
    indices: data.indices,
    coins: data.coins ?? [],
    pins: buildPinItems(pins, rows, data.pinnedMarkets ?? []),
    fxRate: data.fx?.rate,
    fxStale: data.fx?.stale ?? false,
    baseCurrency: settings.baseCurrency,
    hideAmounts: settings.hideAmounts,
    lastUpdated: data.lastUpdated,
    closedMarkets: data.closedMarkets ?? [],
    loading,
    errors,
    sources,
    dataSource: sourceLabel(sources),
    extendedHours: {
      enabled: settings.extendedHours,
      fetching: data.extended?.fetching ?? false,
      fetchedAt: data.extended?.fetchedAt,
      phase: data.extended?.phase ?? 'regular',
      errors: data.extended?.errors ?? [],
    },
    manualRefreshes: data.manualRefreshes ?? 0,
  };
}

export interface ControllerDeps {
  store: HoldingsStore;
  market: MarketDataService;
  settings: SettingsSource;
  /** Pinned tickers; their quotes are fetched like the holdings' (index pins even when the panel is closed). */
  pins?: PinStore;
  now?: () => number;
  /**
   * Quote cache shared with the other editor windows (and kept across restarts): quotes another window fetched
   * recently are used instead of fetching again, and the controller's own fetches are written back.
   */
  cache?: SharedQuoteCache;
  /** Whether the editor window is focused; refreshes are five times less frequent while it is not. Default: always focused. */
  focus?: FocusSource;
  /** Random source for wake-up jitter (so several windows do not all fetch at the same instant). Default Math.random. */
  random?: () => number;
}

/** One quote the snapshot needs, and how to fetch it. */
interface Need {
  key: string;
  clock: MarketClock;
  load: () => Promise<Quote>;
}

/** What the controller knows about one quote: the last good value, when it was fetched, and the last failure. */
interface QuoteEntry {
  quote?: Quote;
  /** When `quote` was fetched (epoch ms). */
  at?: number;
  /** When the last fetch was attempted (successful or not). */
  attemptAt?: number;
  /** Set while the last attempt failed. */
  error?: string;
}

/** How a pre-market / after-hours fetch was asked for: the panel's button, a manual refresh, or the refresh cycle. */
type ExtendedMode = 'button' | 'refresh' | 'auto';

/** What the controller knows about one US holding's pre-market / after-hours price. */
interface ExtendedEntry {
  /** The last reading (undefined = none at the time of the last successful fetch). */
  quote?: ExtendedQuote;
  /** When the last successful fetch finished (epoch ms). */
  at?: number;
  attemptAt?: number;
  error?: string;
}

/** How long after a failed fetch of a closed market's quote to try again. */
const CLOSED_RETRY_MS = 5 * MS_MIN;
/** Wake-ups are never closer together than this. */
const MIN_SLEEP_MS = 1000;
/** Upper bound of the random delay added to each wake-up. */
const MAX_JITTER_MS = 3000;
/** Upper bound of the random delay before the startup refresh when cached data is already on screen. */
const START_JITTER_MS = 1500;

/** A daily history this old is asked for again (the market service caches it for the same hour). */
const HISTORY_REFRESH_MS = 60 * 60 * 1000;
/** How long after a failed history fetch to try again (five times longer while the window is not focused). */
const HISTORY_RETRY_MS = 5 * MS_MIN;

/** What the controller knows about one holding's daily history. */
interface HistoryEntry {
  closes?: DailyClose[];
  /** When `closes` was fetched (epoch ms). */
  at?: number;
  attemptAt?: number;
  error?: string;
}

/**
 * Whether a reading is the one to show in `phase` (with `date` the session date that phase belongs to): a pre-market
 * price only in today's pre-market; an after-hours price from the last session, which can be older than the previous
 * weekday when that was a holiday (the data picks the latest session that exists).
 */
function isCurrentReading(q: ExtendedQuote, phase: ExtendedPhase, date: string): boolean {
  if (phase === 'regular' || q.session !== phase) return false;
  if (phase === 'pre') return q.sessionDate === date;
  const ageDays = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${q.sessionDate}T00:00:00Z`)) / 86_400_000;
  return ageDays >= 0 && ageDays <= 5;
}

function holdingQuoteKey(h: Holding): string {
  return `q:${h.market}:${normalizeSymbol(h.symbol, h.market)}`;
}

/**
 * Central portfolio state. Owns the refresh loop, merges holdings + quotes + FX + indices into a
 * PortfolioSnapshot and notifies listeners (status bar, webview) via onDidUpdate. VS Code agnostic.
 *
 * Refreshing is per quote: each quote is re-fetched only when it is due (see market/schedule.ts) - not at all while
 * its market is closed, apart from one fetch after the close. A single timer sleeps until the earliest due time.
 */
export class PortfolioController implements Disposable {
  private readonly updated = new Emitter<PortfolioSnapshot>();
  /** Fires with a fresh snapshot after every refresh and on holdings / settings changes. */
  readonly onDidUpdate: Event<PortfolioSnapshot> = this.updated.event;

  private readonly entries = new Map<string, QuoteEntry>();
  /** Daily history for the 15D / 30D status bar figure (filled only while one of those is selected). */
  private readonly histories = new Map<string, HistoryEntry>();
  private historyRun?: Promise<void>;
  private historyRerun = false;
  /** The history span the panel is loading for one group, so the status bar's own reload asks for the same one. */
  private historySpanHint?: { group: PortfolioGroup; span: HistorySpan };
  /** Pre-market / after-hours readings by quote key (US holdings only). */
  private readonly extendedEntries = new Map<string, ExtendedEntry>();
  private extendedRun?: Promise<void>;
  private extendedRerun?: ExtendedMode;
  private extendedFetching = false;
  private extendedFetchedAt?: number;
  /** Whether the portfolio panel is open on the Stocks view: the only time pre-market / after-hours prices are fetched on their own. */
  private extendedWatch = false;
  private finnhubIssue?: string;
  /** The shared-cache contents last merged into `entries`. */
  private adoptedFrom?: QuoteCacheData;
  private lastAttemptAt?: number;
  private settings: Settings;
  private current: PortfolioSnapshot;
  private timer?: ReturnType<typeof setTimeout>;
  private startTimer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private rerun?: RefreshReason;
  private manualRefreshes = 0;
  private includeIndices = false;
  private includeCoins = false;
  private pins: Pin[] = [];
  private disposed = false;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly focus: FocusSource;
  private readonly subscriptions: Disposable[] = [];

  constructor(private readonly deps: ControllerDeps) {
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.focus = deps.focus ?? ALWAYS_FOCUSED;
    this.settings = deps.settings.get();
    this.pins = deps.pins?.list() ?? [];
    this.adoptShared();
    this.current = buildSnapshot(deps.store.list(), this.buildData(), this.settings, false, this.pins);
    this.subscriptions.push(deps.store.onDidChange(() => this.onHoldingsChanged()));
    if (deps.pins) this.subscriptions.push(deps.pins.onDidChange(() => this.onPinsChanged()));
    this.subscriptions.push(this.focus.onDidChange((focused) => this.onFocusChanged(focused)));
  }

  /** Latest computed snapshot. */
  get snapshot(): PortfolioSnapshot {
    return this.current;
  }

  /** The refresh interval currently in effect, in seconds. */
  get currentRefreshIntervalSeconds(): number {
    return this.settings.refreshIntervalSeconds;
  }

  /**
   * Starts the refresh loop: fetches whatever is due now, then sleeps until the next quote is due. When cached
   * quotes are already showing, the first fetch waits a random moment so that several windows opening together
   * (e.g. on editor startup) do not all request the same quotes.
   */
  start(): Promise<void> {
    const delay = this.current.lastUpdated !== undefined ? Math.round(this.random() * START_JITTER_MS) : 0;
    if (delay <= 0) return this.refresh('start');
    return new Promise((resolve) => {
      this.startTimer = setTimeout(() => void this.refresh('start').then(resolve), delay);
      (this.startTimer as { unref?: () => void }).unref?.();
    });
  }

  /** Whether refreshes should also fetch index quotes (the panel's Stocks view turns this on while shown). */
  setIncludeIndices(on: boolean): void {
    this.setWatchlists({ indices: on });
  }

  /** Whether refreshes should also fetch the major coins' quotes (the panel's Crypto view turns this on while shown). */
  setIncludeCoins(on: boolean): void {
    this.setWatchlists({ coins: on });
  }

  /** Sets both Markets-table watch-lists at once (one refresh at most); omitted keys are left as they are. */
  setWatchlists(w: { indices?: boolean; coins?: boolean }): void {
    const indices = w.indices ?? this.includeIndices;
    const coins = w.coins ?? this.includeCoins;
    if (indices === this.includeIndices && coins === this.includeCoins) return;
    const turnedOn = (indices && !this.includeIndices) || (coins && !this.includeCoins);
    this.includeIndices = indices;
    this.includeCoins = coins;
    this.rebuild();
    if (turnedOn) void this.refresh('settings');
  }

  /**
   * Whether the portfolio panel is showing the Stocks view. With `stonks.extendedHours` on, pre-market and
   * after-hours prices are fetched on each refresh cycle only while this is true (never with the panel closed).
   */
  setExtendedHoursWatch(on: boolean): void {
    if (on === this.extendedWatch) return;
    this.extendedWatch = on;
    if (on) void this.loadExtended('auto');
    else this.schedule();
  }

  /** True while pre-market / after-hours prices are being kept up to date on their own. */
  get extendedHoursWatching(): boolean {
    return this.extendedAuto();
  }

  /**
   * One-off fetch of the pre-market / after-hours prices of the US holdings (the panel's button), whatever the
   * setting, the session or the last fetch. Resolves when done; failures show as snapshot errors.
   */
  fetchExtendedHours(): Promise<void> {
    return this.loadExtended('button');
  }

  /**
   * Tells the controller which history span the panel is using for a group (undefined = none). It only changes the
   * span of the 15D / 30D status bar figure's own history requests, so that a symbol is not fetched once per span;
   * it never starts a request.
   */
  setHistorySpanHint(hint?: { group: PortfolioGroup; span: HistorySpan }): void {
    this.historySpanHint = hint;
  }

  /** Re-reads settings after a configuration change. No network call unless needed. */
  notifySettingsChanged(): void {
    const prev = this.settings;
    this.settings = this.deps.settings.get();
    if (prev.baseCurrency !== this.settings.baseCurrency) {
      // Re-base instantly when the conversion rate is already known (or not needed) so the UI reacts at once;
      // otherwise wait for the refresh to bring the rate.
      const base = this.settings.baseCurrency;
      if (this.entries.get(FX_KEY)?.quote || this.deps.store.list().every((h) => nativeCurrency(h.market) === base)) this.rebuild(true);
      void this.refresh('settings');
    } else {
      this.rebuild();
      this.schedule();
    }
    // Daily history is needed (and fetched) only while the status bar shows a 15D / 30D figure.
    if (prev.statusBarDuration !== this.settings.statusBarDuration) void this.loadWindowHistory();
    if (!prev.extendedHours && this.settings.extendedHours) void this.loadExtended('auto');
  }

  async toggleHideAmounts(): Promise<void> {
    await this.deps.settings.setHideAmounts(!this.settings.hideAmounts);
    // The configuration change event normally triggers notifySettingsChanged; do it directly too (idempotent).
    this.notifySettingsChanged();
  }

  async setBaseCurrency(currency: Currency): Promise<void> {
    await this.deps.settings.setBaseCurrency(currency);
    this.notifySettingsChanged();
  }

  async setStatusBarDuration(duration: StatusBarDuration): Promise<void> {
    await this.deps.settings.setStatusBarDuration(duration);
    this.notifySettingsChanged();
  }

  /** Resolves when no status bar history fetch is in flight (immediately when none is). */
  windowHistoryIdle(): Promise<void> {
    return this.historyRun ?? Promise.resolve();
  }

  async setRefreshIntervalSeconds(seconds: number): Promise<void> {
    await this.deps.settings.setRefreshIntervalSeconds(seconds);
    this.notifySettingsChanged();
  }

  /**
   * Fetches the quotes that are due now (all of them for a 'manual' or 'key' refresh, whatever the market state).
   * Overlapping calls are coalesced into one follow-up run.
   */
  refresh(reason: RefreshReason = 'manual'): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.running) {
      this.rerun = reason === 'manual' || reason === 'key' || !this.rerun ? reason : this.rerun;
      return this.running;
    }
    this.running = (async () => {
      let r: RefreshReason | undefined = reason;
      try {
        while (r && !this.disposed) {
          this.rerun = undefined;
          await this.doRefresh(r);
          // After the quotes are on screen; the figure that needs history appears when it arrives.
          void this.loadWindowHistory();
          void this.loadExtended(r === 'manual' || r === 'key' ? 'refresh' : 'auto');
          r = this.rerun;
        }
      } finally {
        this.running = undefined;
        this.schedule();
      }
    })();
    return this.running;
  }

  /**
   * Portfolio series (value, invested, P/L, P/L %) in the base currency for a chart range: daily closes for
   * 15D / 30D, 15-minute bars over the last 24h for 1D. `group` restricts it to stocks or crypto holdings. `span`
   * is the daily history to load for 15D / 30D: '3mo' while something else on screen needs the longer series, so that
   * each symbol is requested once. The plotted window is the same either way.
   */
  async getHistorySeries(range: ChartRange = DEFAULT_CHART_RANGE, group?: PortfolioGroup, span?: HistorySpan): Promise<HistorySeries> {
    const holdings = this.deps.store.list().filter((h) => !group || marketGroup(h.market) === group);
    const base = this.settings.baseCurrency;
    const errors: string[] = [];
    const needsFx = holdings.some((h) => nativeCurrency(h.market) !== base);
    const common = { range, baseCurrency: base, hideAmounts: this.settings.hideAmounts };

    if (range === '1D') {
      const settled = await mapSettled(holdings, 4, (h) => this.deps.market.getIntraday(h));
      const items = holdings.map((holding, i) => {
        const r = settled[i];
        if (!r.ok) errors.push(`${holdingLabel(holding)}: ${r.error.message}`);
        return { holding, points: r.ok ? r.value : undefined };
      });
      let fxSeries: IntradayPoint[] | undefined;
      let usdInr = this.fxRate();
      if (needsFx) {
        try {
          fxSeries = await this.deps.market.getFxIntraday();
        } catch {
          // fall back to the spot rate below
        }
        if (!fxSeries?.length && usdInr === undefined) {
          try {
            usdInr = (await this.deps.market.getFxRate()).rate;
          } catch (e) {
            errors.push(`USDINR: ${errorMessage(e)}`);
          }
        }
      }
      return { ...common, points: buildIntradaySeries(items, { base, usdInr, fxSeries, now: this.now() }), errors };
    }

    const settled = await mapSettled(holdings, 4, (h) => this.monthOfCloses(h, span));
    const items = holdings.map((holding, i) => {
      const r = settled[i];
      if (!r.ok) errors.push(`${holdingLabel(holding)}: ${r.error.message}`);
      return { holding, closes: r.ok ? r.value : undefined };
    });
    let usdInr = this.fxRate();
    if (needsFx && usdInr === undefined) {
      try {
        usdInr = (await this.deps.market.getFxRate()).rate;
      } catch (e) {
        errors.push(`USDINR: ${errorMessage(e)}`);
      }
    }
    return { ...common, points: buildHistorySeries(items, { base, usdInr, days: range === '15D' ? 15 : 30 }), errors };
  }

  /**
   * Daily closes of one group's holdings, for the panel's history visuals: one request per symbol, at most 4 at a
   * time. Only the panel calls this; the controller never loads them on its own. When `isCurrent` turns false (the
   * result is no longer wanted) the requests not yet made are skipped.
   */
  async getDailyHistory(group: PortfolioGroup, span: HistorySpan, isCurrent: () => boolean = () => true): Promise<DailyHistory> {
    const holdings = this.deps.store.list().filter((h) => marketGroup(h.market) === group);
    const base = this.settings.baseCurrency;
    const refs = [...new Map(holdings.map((h) => [symbolKey(h), h]))];
    const settled = await mapSettled(refs, 4, ([, h]) => (isCurrent() ? this.deps.market.getHistory(h, span) : Promise.reject(new Error('superseded'))));
    const closes = new Map<string, DailyClose[]>();
    const errors: string[] = [];
    refs.forEach(([key], i) => {
      const r = settled[i];
      if (r.ok) closes.set(key, r.value);
      else errors.push(`${key}: ${r.error.message}`);
    });
    let usdInr = this.fxRate();
    if (usdInr === undefined && isCurrent() && holdings.some((h) => nativeCurrency(h.market) !== base)) {
      try {
        usdInr = (await this.deps.market.getFxRate()).rate;
      } catch (e) {
        errors.push(`USDINR: ${errorMessage(e)}`);
      }
    }
    return { holdings, closes, errors, usdInr };
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.startTimer) clearTimeout(this.startTimer);
    this.subscriptions.forEach((s) => s.dispose());
    this.updated.dispose();
  }

  // ---- internals ----

  private onHoldingsChanged(): void {
    // Show the new list immediately (removed holdings disappear); then fetch quotes for any holding that has none.
    this.rebuild();
    void this.refresh('holdings');
  }

  private onFocusChanged(focused: boolean): void {
    if (focused) void this.refresh('focus'); // fetches whatever went stale at the normal pace while unfocused
    else this.schedule(); // lengthen the pending wake-up
  }

  private onPinsChanged(): void {
    const before = this.pinnedMarketDefs().map((d) => d.symbol).join(',');
    this.pins = this.deps.pins?.list() ?? [];
    const defs = this.pinnedMarketDefs();
    this.rebuild();
    // Newly pinned market rows need a quote now rather than at the next wake-up.
    if (defs.length > 0 && defs.map((d) => d.symbol).join(',') !== before) void this.refresh('settings');
  }

  /** Market rows (indices today) currently pinned, in pin order. */
  private pinnedMarketDefs(): IndexDef[] {
    const out: IndexDef[] = [];
    for (const p of this.pins) {
      const def = p.kind === 'market' ? findMarketDef(p.symbol) : undefined;
      if (def) out.push(def);
    }
    return out;
  }

  /**
   * Takes over quotes that another window (or an earlier session) fetched more recently than ours. Returns whether
   * anything changed.
   */
  private adoptShared(): boolean {
    const cache = this.deps.cache;
    if (!cache) return false;
    const stored = cache.load();
    if (stored === this.adoptedFrom) return false; // nothing written since we last looked
    this.adoptedFrom = stored;
    let changed = false;
    for (const [key, c] of Object.entries(stored)) {
      const cur = this.entries.get(key);
      if (cur?.at !== undefined && cur.at >= c.at) continue;
      this.entries.set(key, { quote: c.quote, at: c.at, attemptAt: c.at });
      changed = true;
    }
    return changed;
  }

  private fxRate(): number | undefined {
    return this.entries.get(FX_KEY)?.quote?.price;
  }

  /** Everything the current holdings, pins and open watch-lists need quotes for, de-duplicated by quote key. */
  private collectNeeds(): Need[] {
    const { market } = this.deps;
    const needs = new Map<string, Need>();
    const add = (n: Need) => {
      if (!needs.has(n.key)) needs.set(n.key, n);
    };
    const holdings = this.deps.store.list();
    for (const h of holdings) add({ key: holdingQuoteKey(h), clock: clockForMarket(h.market), load: () => market.getQuote(h) });
    if (holdings.some((h) => nativeCurrency(h.market) !== this.settings.baseCurrency)) {
      add({ key: FX_KEY, clock: 'FX', load: () => market.getFxQuote() });
    }
    const marketDefs = [...(this.includeIndices ? INDICES : []), ...(this.includeCoins ? COINS : []), ...this.pinnedMarketDefs()];
    for (const def of marketDefs) add({ key: marketQuoteKey(def), clock: clockForIndex(def), load: () => market.getMarketQuote(def) });
    return [...needs.values()];
  }

  private intervalMs(clock: MarketClock): number {
    return refreshIntervalMs(clock, this.settings.refreshIntervalSeconds, this.focus.focused);
  }

  /** When this quote should next be fetched (<= now means due). */
  private dueAt(n: Need, now: number): number {
    const e = this.entries.get(n.key);
    const interval = this.intervalMs(n.clock);
    const due = nextDueAt(n.clock, e?.at, now, interval);
    if (e?.attemptAt !== undefined && (e.at === undefined || e.attemptAt > e.at)) {
      // The last attempt failed: do not retry before the normal interval (sooner would hammer a failing endpoint).
      return Math.max(due, e.attemptAt + (sessionAt(n.clock, now).open ? interval : CLOSED_RETRY_MS));
    }
    return due;
  }

  private buildData(): FetchedData {
    const holdings = this.deps.store.list();
    /** Entries behind what is on screen: "last updated" is the newest of them. */
    const used: QuoteEntry[] = [];
    const quotes = new Map<string, Quote>();
    const quoteErrors = new Map<string, string>();
    for (const h of holdings) {
      const e = this.entries.get(holdingQuoteKey(h));
      if (!e) continue;
      used.push(e);
      if (e.quote) quotes.set(h.id, e.quote);
      if (e.error) quoteErrors.set(h.id, e.error);
    }
    const fxEntry = this.entries.get(FX_KEY);
    if (fxEntry && holdings.some((h) => nativeCurrency(h.market) !== this.settings.baseCurrency)) used.push(fxEntry);
    const fx = fxEntry?.quote ? { rate: fxEntry.quote.price, stale: fxEntry.error !== undefined } : undefined;
    let fxError: string | undefined;
    if (fxEntry?.error) fxError = fx ? 'Live USDINR rate unavailable; using last known rate.' : `USDINR rate unavailable: ${fxEntry.error}`;
    const result = (index: IndexDef): IndexResult => {
      const e = this.entries.get(marketQuoteKey(index));
      if (e) used.push(e);
      return e?.quote ? { index, quote: e.quote } : { index, error: e?.error ?? 'No quote yet' };
    };
    const indices = this.includeIndices ? INDICES.map(result) : [];
    const coins = this.includeCoins ? COINS.map(result) : [];
    const pinnedMarkets = this.pinnedMarketDefs().map(result);
    let lastUpdated: number | undefined;
    for (const e of used) if (e.at !== undefined && (lastUpdated === undefined || e.at > lastUpdated)) lastUpdated = e.at;
    const now = this.now();
    const closedMarkets: ClosedMarket[] = [];
    if (holdings.some((h) => clockForMarket(h.market) === 'IN') && !sessionAt('IN', now).open) closedMarkets.push('India');
    if (holdings.some((h) => h.market === 'US') && !sessionAt('US', now).open) closedMarkets.push('US');
    return {
      quotes,
      quoteErrors,
      fx,
      fxError,
      indices,
      coins,
      pinnedMarkets,
      finnhubIssue: this.finnhubIssue,
      lastUpdated: lastUpdated ?? this.lastAttemptAt,
      closedMarkets,
      windowHistory: windowDays(this.settings.statusBarDuration) !== undefined ? this.windowHistory(holdings, now) : undefined,
      extended: this.extendedData(holdings, now),
      manualRefreshes: this.manualRefreshes,
    };
  }

  /** The readings that are current at `now` (a pre-market price stops being shown at the open, and so on) and the fetch state. */
  private extendedData(holdings: readonly Holding[], now: number): NonNullable<FetchedData['extended']> {
    const timing = extendedTimingAt(now);
    const quotes = new Map<string, ExtendedQuote>();
    const errors: string[] = [];
    const seen = new Set<string>();
    for (const h of holdings) {
      if (h.market !== 'US') continue;
      const e = this.extendedEntries.get(holdingQuoteKey(h));
      const q = e?.quote;
      if (q && isCurrentReading(q, timing.phase, dateOfDay(timing.day))) quotes.set(h.id, q);
      if (e?.error && !seen.has(h.symbol)) {
        seen.add(h.symbol);
        errors.push(`${h.symbol}: ${e.error}`);
      }
    }
    return { quotes, fetching: this.extendedFetching, fetchedAt: this.extendedFetchedAt, phase: timing.phase, errors };
  }

  private extendedAuto(): boolean {
    return this.settings.extendedHours && this.extendedWatch && this.deps.store.list().some((h) => h.market === 'US');
  }

  /** When this US holding's extended price should next be fetched (<= now means due; Infinity = not until the session changes). */
  private extendedDueAt(key: string, now: number): number {
    const t = extendedTimingAt(now);
    if (t.phase === 'regular') return Infinity;
    const e = this.extendedEntries.get(key);
    const lastTry = e?.attemptAt ?? e?.at;
    if (lastTry === undefined) return now;
    const interval = this.intervalMs('US');
    const phaseStart = t.phase === 'pre' ? t.windows.pre.start : t.windows.regular.end;
    if (e?.at === undefined || e.at < phaseStart) return e?.error ? lastTry + interval : now; // nothing from this session yet
    if (t.phase === 'post' && e.at >= t.windows.post.end) return Infinity; // the final after-hours price is in
    return lastTry + interval;
  }

  /** The earliest time any US holding's extended price is due (the close, while the regular session is on). */
  private extendedWakeAt(now: number): number {
    const t = extendedTimingAt(now);
    if (t.phase === 'regular') return t.windows.regular.end;
    let due = Infinity;
    for (const h of this.deps.store.list()) if (h.market === 'US') due = Math.min(due, this.extendedDueAt(holdingQuoteKey(h), now));
    return due === Infinity ? nextPreMarketStart(now) : due; // the final after-hours price is in: look again when the next pre-market starts
  }

  /**
   * Daily closes for the chart and the status bar figure, which never need more than a month: when the longer series
   * asked for on behalf of the visuals cannot be loaded, the month already in hand does.
   */
  private async monthOfCloses(h: Holding, span?: HistorySpan): Promise<DailyClose[]> {
    try {
      return await this.deps.market.getHistory(h, span);
    } catch (e) {
      const month = this.deps.market.cachedMonth(h);
      if (month) return month;
      throw e;
    }
  }

  private windowHistory(holdings: readonly Holding[], now: number): WindowHistory {
    const closes = new Map<string, DailyClose[]>();
    const failed = new Set<string>();
    for (const h of holdings) {
      const e = this.histories.get(symbolKey(h));
      if (e?.closes) closes.set(h.id, e.closes);
      else if (e?.error) failed.add(h.id);
    }
    return { closes, failed, today: localDate(now) };
  }

  private historyRetryMs(): number {
    return HISTORY_RETRY_MS * (this.focus.focused ? 1 : 5);
  }

  /** Whether this holding's history should be (re)fetched: never fetched, a failed fetch past its retry delay, or an hour old. */
  private historyDue(key: string, now: number): boolean {
    const e = this.histories.get(key);
    if (!e) return true;
    if (e.error) return e.attemptAt === undefined || now - e.attemptAt >= this.historyRetryMs();
    return e.at === undefined || now - e.at >= HISTORY_REFRESH_MS;
  }

  /** When the earliest failed history fetch may be retried (Infinity if none, or if a fetch is running). */
  private historyRetryAt(): number {
    if (windowDays(this.settings.statusBarDuration) === undefined || this.historyRun) return Infinity;
    let at = Infinity;
    for (const h of this.deps.store.list()) {
      const e = this.histories.get(symbolKey(h));
      if (e?.error && e.attemptAt !== undefined) at = Math.min(at, e.attemptAt + this.historyRetryMs());
    }
    return at;
  }

  /**
   * Loads the daily history behind the 15D / 30D status bar figure, a few symbols at a time, and rebuilds the
   * snapshot when it arrives. Does nothing for 1D / Total (the history is not fetched at all then). The market
   * service caches history for an hour, and failures are retried only after a delay, so calling this on every
   * refresh cycle is cheap. Overlapping calls are coalesced.
   */
  private loadWindowHistory(): Promise<void> {
    if (this.disposed || windowDays(this.settings.statusBarDuration) === undefined) return Promise.resolve();
    if (this.historyRun) {
      this.historyRerun = true;
      return this.historyRun;
    }
    this.historyRun = (async () => {
      try {
        do {
          this.historyRerun = false;
          await this.fetchWindowHistories();
        } while (this.historyRerun && !this.disposed && windowDays(this.settings.statusBarDuration) !== undefined);
      } finally {
        this.historyRun = undefined;
        this.schedule();
      }
    })();
    return this.historyRun;
  }

  private async fetchWindowHistories(): Promise<void> {
    const days = windowDays(this.settings.statusBarDuration);
    if (days === undefined) return;
    const now = this.now();
    const start = windowStartDate(localDate(now), days);
    const holdings = this.deps.store.list();
    const live = new Set(holdings.map(symbolKey));
    for (const key of this.histories.keys()) if (!live.has(key)) this.histories.delete(key);
    const due = new Map<string, Holding>();
    for (const h of holdings) {
      const key = symbolKey(h);
      // A holding bought inside the window counts from its buy price: it needs no history.
      if (!due.has(key) && !boughtInWindow(h, start) && this.historyDue(key, now)) due.set(key, h);
    }
    if (due.size === 0) return;
    const refs = [...due];
    const hint = this.historySpanHint;
    const results = await mapSettled(refs, 4, ([, h]) =>
      this.monthOfCloses(h, hint && marketGroup(h.market) === hint.group ? hint.span : undefined),
    );
    if (this.disposed) return;
    const done = this.now();
    refs.forEach(([key], i) => {
      const r = results[i];
      const prev = this.histories.get(key);
      if (r.ok) this.histories.set(key, { closes: r.value, at: done, attemptAt: done });
      else this.histories.set(key, { closes: prev?.closes, at: prev?.at, attemptAt: done, error: r.error.message });
    });
    this.rebuild();
  }

  /**
   * Fetches pre-market / after-hours prices. Only the panel's button ('button') works whatever the setting is; the
   * other modes run only while they are kept up to date on their own (setting on, panel open on the Stocks view):
   * 'auto' fetches the holdings that are due, 'refresh' (a manual refresh) all of them unless the regular session is
   * on. Overlapping calls are coalesced.
   */
  private loadExtended(mode: ExtendedMode): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (mode !== 'button' && !this.extendedAuto()) return Promise.resolve();
    if (this.extendedRun) {
      this.extendedRerun = mode === 'button' || this.extendedRerun === 'button' ? 'button' : mode === 'refresh' || this.extendedRerun === 'refresh' ? 'refresh' : 'auto';
      return this.extendedRun;
    }
    this.extendedRun = (async () => {
      try {
        let next: ExtendedMode | undefined = mode;
        while (next && !this.disposed) {
          this.extendedRerun = undefined;
          if (next === 'button' || this.extendedAuto()) await this.fetchExtended(next);
          next = this.extendedRerun;
        }
      } finally {
        this.extendedRun = undefined;
        this.schedule();
      }
    })();
    return this.extendedRun;
  }

  private async fetchExtended(mode: ExtendedMode): Promise<void> {
    const now = this.now();
    const all = mode === 'button' || (mode === 'refresh' && extendedTimingAt(now).phase !== 'regular');
    const refs = new Map<string, Holding>();
    for (const h of this.deps.store.list()) {
      if (h.market !== 'US') continue;
      const key = holdingQuoteKey(h);
      if (!refs.has(key) && (all || this.extendedDueAt(key, now) <= now)) refs.set(key, h);
    }
    if (refs.size === 0) return;
    this.extendedFetching = true;
    this.rebuild();
    try {
      const todo = [...refs];
      const results = await mapSettled(todo, 4, ([, h]) => this.deps.market.getExtendedQuote(h, { fresh: all }));
      if (this.disposed) return;
      const done = this.now();
      let ok = false;
      todo.forEach(([key], i) => {
        const r = results[i];
        const prev = this.extendedEntries.get(key);
        if (r.ok) {
          ok = true;
          this.extendedEntries.set(key, { quote: r.value, at: done, attemptAt: done });
        } else {
          this.extendedEntries.set(key, { quote: prev?.quote, at: prev?.at, attemptAt: done, error: r.error.message });
        }
      });
      if (ok) this.extendedFetchedAt = done;
    } finally {
      this.extendedFetching = false;
      this.rebuild();
    }
  }

  private rebuild(loading = this.running !== undefined): void {
    this.current = buildSnapshot(this.deps.store.list(), this.buildData(), this.settings, loading, this.pins);
    if (!this.disposed) this.updated.fire(this.current);
  }

  /** Sleeps until the earliest quote is due (never longer than MAX_SLEEP_MS, so a long sleep / clock change is re-checked). */
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.disposed) return;
    const needs = this.collectNeeds();
    if (needs.length === 0) return; // nothing to keep fresh: no timer at all
    if (this.adoptShared()) this.rebuild(); // another window fetched in the meantime: show it and wake up later
    const now = this.now();
    let due = Infinity;
    for (const n of needs) due = Math.min(due, this.dueAt(n, now));
    due = Math.min(due, this.historyRetryAt());
    if (this.extendedAuto() && !this.extendedRun) due = Math.min(due, this.extendedWakeAt(now));
    const jitter = this.random() * Math.min(MAX_JITTER_MS, this.settings.refreshIntervalSeconds * 50);
    const delay = Math.min(MAX_SLEEP_MS, Math.max(MIN_SLEEP_MS, due - now + jitter));
    this.timer = setTimeout(() => void this.refresh('timer'), delay);
    // Don't keep the Node process alive just for the timer (matters for tests / smoke scripts).
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async doRefresh(reason: RefreshReason): Promise<void> {
    const { market } = this.deps;
    this.settings = this.deps.settings.get();
    const force = reason === 'manual' || reason === 'key';
    if (reason === 'manual') this.manualRefreshes++;
    const now = this.now();
    const adopted = this.adoptShared();
    const todo = this.collectNeeds().filter((n) => force || this.dueAt(n, now) <= now);
    if (todo.length === 0) {
      if (adopted || this.current.loading) this.rebuild(false);
      return;
    }
    if (this.current.lastUpdated === undefined) this.rebuild(true);
    market.clearQuoteCache();
    const results = await mapSettled(todo, 4, (n) => n.load());
    const done = this.now();
    this.lastAttemptAt = done;
    const fetched: QuoteCacheData = {};
    todo.forEach((n, i) => {
      const r = results[i];
      const prev = this.entries.get(n.key);
      if (r.ok) {
        this.entries.set(n.key, { quote: r.value, at: done, attemptAt: done });
        fetched[n.key] = { quote: r.value, at: done };
      } else {
        this.entries.set(n.key, { quote: prev?.quote, at: prev?.at, attemptAt: done, error: r.error.message });
      }
    });
    if (Object.keys(fetched).length > 0) this.deps.cache?.save(fetched);
    const issue = market.getFinnhubIssue();
    this.finnhubIssue = issue ? FINNHUB_MESSAGES[issue] : undefined;
    this.rebuild(false);
  }
}

const FX_KEY = 'fx';

function marketQuoteKey(def: IndexDef): string {
  return `i:${def.symbol}`;
}
