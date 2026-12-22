import { mapSettled, errorMessage } from '../util/async';
import { FX_SYMBOL, COINS, DailyClose, ExtendedQuote, HistorySpan, IndexDef, INDICES, IntradayPoint, ProviderId, Quote, SymbolRef } from '../types';
import { normalizeSymbol } from '../symbols';
import { FetchFn, HttpError } from './http';
import { FinnhubProvider } from './finnhub';
import { withRateLimitBackoff } from './rateLimit';
import { monthSpanStart, YahooProvider } from './yahoo';

/** A daily series shorter than this (per requested span) is treated as broken; see fetchHistory. */
const SPARSE_HISTORY_DAYS: Record<HistorySpan, number> = { '1mo': 5, '3mo': 15 };
const SPARSE_INTRADAY_POINTS = 10;

/** How long intraday series stay cached (and the minimum gap between 1D chart reloads). */
export const INTRADAY_TTL_MS = 5 * 60 * 1000;

export interface MarketDataOptions {
  fetch: FetchFn;
  /** Returns the Finnhub API key, if any. Must be synchronous (cache the secret in memory). */
  getFinnhubKey: () => string | undefined;
  now?: () => number;
  /** In-cycle quote cache TTL. Default 10s; cleared explicitly at the start of every refresh cycle. */
  quoteTtlMs?: number;
  /** History cache TTL. Default 1 hour. */
  historyTtlMs?: number;
  /** Intraday (15m bars) cache TTL. Default 5 minutes. */
  intradayTtlMs?: number;
  /** Max concurrent requests for batch calls. Default 4. */
  concurrency?: number;
}

export interface FxResult {
  /** USD -> INR */
  rate: number;
  /** True when the live fetch failed and the last known rate is returned. */
  stale: boolean;
}

export interface IndexResult {
  index: IndexDef;
  quote?: Quote;
  error?: string;
}

export type FinnhubIssue = 'rejected' | 'rate-limited' | 'error';

interface CacheEntry<T> {
  at: number;
  promise: Promise<T>;
}

interface SeriesEntry<T> {
  at: number;
  value?: T;
  promise?: Promise<T>;
}

export class MarketDataService {
  readonly yahoo: YahooProvider;
  readonly finnhub: FinnhubProvider;

  private readonly now: () => number;
  private readonly quoteTtl: number;
  private readonly historyTtl: number;
  private readonly intradayTtl: number;
  private readonly concurrency: number;
  private quotes = new Map<string, CacheEntry<Quote>>();
  private extended = new Map<string, CacheEntry<ExtendedQuote | undefined>>();
  private history = new Map<string, SeriesEntry<DailyClose[]>>();
  private intraday = new Map<string, SeriesEntry<IntradayPoint[]>>();
  private lastFx?: number;
  private finnhubIssue?: FinnhubIssue;

  constructor(opts: MarketDataOptions) {
    this.now = opts.now ?? Date.now;
    // After an HTTP 429 a host is left alone for a while (30s doubling to 10 min) instead of being hit every cycle.
    const fetchFn = withRateLimitBackoff(opts.fetch, this.now);
    this.yahoo = new YahooProvider(fetchFn);
    this.finnhub = new FinnhubProvider(fetchFn, opts.getFinnhubKey);
    this.quoteTtl = opts.quoteTtlMs ?? 10_000;
    this.historyTtl = opts.historyTtlMs ?? 60 * 60 * 1000;
    this.intradayTtl = opts.intradayTtlMs ?? INTRADAY_TTL_MS;
    this.concurrency = opts.concurrency ?? 4;
  }

  /** Latest Finnhub problem seen since the last successful Finnhub call (undefined = none). */
  getFinnhubIssue(): FinnhubIssue | undefined {
    return this.finnhubIssue;
  }

  /** Call at the start of every refresh cycle so quotes are re-fetched. */
  clearQuoteCache(): void {
    this.quotes.clear();
    this.extended.clear();
  }

  clearAll(): void {
    this.quotes.clear();
    this.extended.clear();
    this.history.clear();
    this.intraday.clear();
    this.finnhubIssue = undefined;
  }

  /** Quote with Finnhub-first (when keyed and supported) and per-symbol fallback to Yahoo. */
  getQuote(ref: SymbolRef, opts: { fresh?: boolean } = {}): Promise<Quote> {
    const key = `q:${ref.market}:${normalizeSymbol(ref.symbol, ref.market)}`;
    return this.cachedQuote(key, opts.fresh ?? false, () => this.fetchQuote(ref));
  }

  private async fetchQuote(ref: SymbolRef): Promise<Quote> {
    if (this.finnhub.supports(ref.market)) {
      try {
        const q = await this.finnhub.getQuote(ref.symbol, ref.market);
        this.finnhubIssue = undefined;
        return q;
      } catch (e) {
        this.finnhubIssue = classifyFinnhubError(e);
        // fall through to Yahoo
      }
    }
    return this.yahoo.getQuote(ref.symbol, ref.market);
  }

  /**
   * Pre-market / after-hours price of a US stock (Yahoo only: Finnhub's free quote has no extended-hours data), or
   * undefined when there is none at the moment (regular session, no trade yet, non-US symbol, no extended data).
   * Concurrent calls share one request.
   */
  getExtendedQuote(ref: SymbolRef, opts: { fresh?: boolean } = {}): Promise<ExtendedQuote | undefined> {
    if (ref.market !== 'US') return Promise.resolve(undefined);
    const key = `x:${normalizeSymbol(ref.symbol, ref.market)}`;
    const hit = this.extended.get(key);
    if (!opts.fresh && hit && this.now() - hit.at < this.quoteTtl) return hit.promise;
    const promise = this.yahoo.getExtended(ref.symbol, ref.market, this.now());
    const entry: CacheEntry<ExtendedQuote | undefined> = { at: this.now(), promise };
    this.extended.set(key, entry);
    promise.catch(() => {
      if (this.extended.get(key) === entry) this.extended.delete(key);
    });
    return promise;
  }

  /** USD -> INR quote from Yahoo (throws when the fetch fails; callers keep their last known rate). */
  getFxQuote(): Promise<Quote> {
    return this.cachedQuote('fx', false, () => this.yahoo.getQuoteRaw(FX_SYMBOL));
  }

  /** USD -> INR rate from Yahoo. Falls back to the last known rate (stale: true) when the fetch fails. */
  async getFxRate(): Promise<FxResult> {
    try {
      const q = await this.getFxQuote();
      this.lastFx = q.price;
      return { rate: q.price, stale: false };
    } catch (e) {
      if (this.lastFx !== undefined) return { rate: this.lastFx, stale: true };
      throw e;
    }
  }

  getIndexQuotes(): Promise<IndexResult[]> {
    return this.getMarketQuotes(INDICES);
  }

  /** Quotes for the major coins (Crypto view's Markets table). */
  getCoinQuotes(): Promise<IndexResult[]> {
    return this.getMarketQuotes(COINS);
  }

  /** Quote for one watch-list market (index or coin) by Yahoo symbol. Coins trade 24/7: their day change is the rolling 24h one. */
  getMarketQuote(index: IndexDef): Promise<Quote> {
    return this.cachedQuote(`i:${index.symbol}`, false, () => this.yahoo.getQuoteRaw(index.symbol, index.region === 'Crypto'));
  }

  /** Quotes for watch-list markets (indices and coins) by Yahoo symbol, with per-symbol errors. */
  async getMarketQuotes(defs: readonly IndexDef[]): Promise<IndexResult[]> {
    const settled = await mapSettled(defs, this.concurrency, (index) => this.getMarketQuote(index));
    return defs.map((index, i) => {
      const r = settled[i];
      return r.ok ? { index, quote: r.value } : { index, error: errorMessage(r.error) };
    });
  }

  /**
   * Daily closes (Yahoo) for about one month or three, cached for an hour; stale cache is served if a refetch fails.
   *
   * A three-month series contains the one-month one, so while a symbol's '3mo' series is fresh (or on its way) a
   * '1mo' request is answered with it instead of fetching the same days again. The result can therefore reach further
   * back than asked; callers cut their own window out of it.
   */
  getHistory(ref: SymbolRef, span: HistorySpan = '1mo'): Promise<DailyClose[]> {
    const symbol = `${ref.market}:${normalizeSymbol(ref.symbol, ref.market)}`;
    const monthKey = `h:${symbol}`;
    const quarterKey = `h3:${symbol}`;
    const load = () => this.fetchHistory(ref, span);
    if (span === '3mo') return this.cachedSeries(this.history, quarterKey, this.historyTtl, load);

    const quarter = this.history.get(quarterKey);
    if (quarter && this.now() - quarter.at < this.historyTtl) {
      if (quarter.value) return Promise.resolve(quarter.value);
      if (quarter.promise) {
        return quarter.promise.catch((e) => {
          const own = this.history.get(monthKey)?.value;
          if (own) return own; // serve the stale month series, as a failed '1mo' refetch would
          throw e;
        });
      }
    }
    // An expired three-month series is still a better answer to a failed fetch than none.
    return this.cachedSeries(this.history, monthKey, this.historyTtl, load, () => this.history.get(quarterKey)?.value);
  }

  /** The '1mo' series in hand, however old; undefined if there is none. Never makes a request. */
  cachedMonth(ref: SymbolRef): DailyClose[] | undefined {
    return this.history.get(`h:${ref.market}:${normalizeSymbol(ref.symbol, ref.market)}`)?.value;
  }

  /**
   * ~5 trading days of 15-minute closes (Yahoo) for the 1D chart, cached for 5 minutes; stale cache is served
   * if a refetch fails. The extra days before the 24h window let symbols that have not traded yet today seed
   * their forward-fill.
   */
  getIntraday(ref: SymbolRef): Promise<IntradayPoint[]> {
    const key = `hi:${ref.market}:${normalizeSymbol(ref.symbol, ref.market)}`;
    return this.cachedSeries(this.intraday, key, this.intradayTtl, () => this.fetchIntraday(ref));
  }

  /** Intraday USDINR=X series, used to convert holdings at the rate prevailing at each chart point. */
  getFxIntraday(): Promise<IntradayPoint[]> {
    return this.cachedSeries(this.intraday, `hi:fx`, this.intradayTtl, () => this.yahoo.getIntradayRaw(FX_SYMBOL));
  }

  private cachedSeries<T>(
    cache: Map<string, SeriesEntry<T>>,
    key: string,
    ttl: number,
    load: () => Promise<T>,
    /** Another cached value to fall back on when the load fails and this entry has none. */
    fallback?: () => T | undefined,
  ): Promise<T> {
    const entry = cache.get(key);
    if (entry && this.now() - entry.at < ttl) {
      if (entry.value) return Promise.resolve(entry.value);
      if (entry.promise) return entry.promise;
    }
    const stale = entry?.value ?? fallback?.();
    const promise = load()
      .then((value) => {
        cache.set(key, { at: this.now(), value });
        return value;
      })
      .catch((e) => {
        if (stale) {
          // serve the stale series and retry in a minute
          cache.set(key, { at: this.now() - ttl + 60_000, value: stale });
          return stale;
        }
        cache.delete(key);
        throw e;
      });
    cache.set(key, { at: this.now(), promise });
    return promise;
  }

  private async fetchHistory(ref: SymbolRef, span: HistorySpan): Promise<DailyClose[]> {
    const h = await this.yahoo.getHistory(ref.symbol, ref.market, span);
    // Yahoo's BSE (.BO) listings are sometimes nearly empty (a single bar). The same company's
    // NSE series is a close proxy for the chart, so use it when BSE history is too sparse.
    if (ref.market !== 'BSE') return h;
    // The last month of a three-month series is chosen by the one-month rule, so that whatever is computed from that
    // month does not depend on which of the two series was loaded.
    const month = span === '3mo' ? monthSpanStart(ref.market, this.now()) : '';
    const older = h.filter((c) => c.date < month);
    const recent = h.filter((c) => c.date >= month);
    const sparse = h.length < SPARSE_HISTORY_DAYS[span];
    const sparseMonth = recent.length < SPARSE_HISTORY_DAYS['1mo'];
    if (!sparse && !sparseMonth) return h;
    try {
      const nse = await this.yahoo.getHistory(ref.symbol, 'NSE', span);
      const fuller = (own: DailyClose[], other: DailyClose[]) => (other.length > own.length ? other : own);
      return [
        ...(sparse ? fuller(older, nse.filter((c) => c.date < month)) : older),
        ...(sparseMonth ? fuller(recent, nse.filter((c) => c.date >= month)) : recent),
      ];
    } catch {
      return h; // keep the sparse BSE series
    }
  }

  private async fetchIntraday(ref: SymbolRef): Promise<IntradayPoint[]> {
    const h = await this.yahoo.getIntraday(ref.symbol, ref.market);
    // Same BSE (.BO) sparsity workaround as for daily history: fall back to the NSE listing.
    if (ref.market === 'BSE' && h.length < SPARSE_INTRADAY_POINTS) {
      try {
        const nse = await this.yahoo.getIntraday(ref.symbol, 'NSE');
        if (nse.length > h.length) return nse;
      } catch {
        // keep the sparse BSE series
      }
    }
    return h;
  }

  private cachedQuote(key: string, fresh: boolean, load: () => Promise<Quote>): Promise<Quote> {
    const hit = this.quotes.get(key);
    if (!fresh && hit && this.now() - hit.at < this.quoteTtl) return hit.promise;
    const promise = load();
    const entry: CacheEntry<Quote> = { at: this.now(), promise };
    this.quotes.set(key, entry);
    promise.catch(() => {
      if (this.quotes.get(key) === entry) this.quotes.delete(key);
    });
    return promise;
  }
}

export function classifyFinnhubError(e: unknown): FinnhubIssue {
  if (e instanceof HttpError) {
    if (e.status === 401 || e.status === 403) return 'rejected';
    if (e.status === 429) return 'rate-limited';
  }
  return 'error';
}

export function sourceLabel(sources: Iterable<ProviderId>): string {
  const set = new Set(sources);
  if (set.size === 0) return 'n/a';
  return [...set].map((s) => (s === 'finnhub' ? 'Finnhub' : 'Yahoo Finance')).join(' + ');
}
