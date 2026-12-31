import { mapSettled, errorMessage } from '../util/async';
import { FX_SYMBOL, COINS, DailyClose, ExtendedQuote, HistorySpan, IndexDef, INDICES, IntradayPoint, ProviderId, Quote, SymbolRef } from '../types';
import { normalizeSymbol } from '../symbols';
import { FetchFn, HttpError, NotFoundError } from './http';
import { FinnhubProvider } from './finnhub';
import { NamedQuote } from './provider';
import { withRateLimitBackoff } from './rateLimit';
import { istOffset, localOf, MS_DAY } from './hours';
import { monthSpanStart, saysMissing, YahooProvider } from './yahoo';

/** A daily series shorter than this (per requested span) is treated as broken; see fetchHistory. */
const SPARSE_HISTORY_DAYS: Record<HistorySpan, number> = { '1mo': 5, '3mo': 15 };
const SPARSE_INTRADAY_POINTS = 10;
/** NSE and BSE prices of one share differ by far less than this at the same time, and than the second when days lie in between. */
const SAME_TIME_TOLERANCE = 0.05;
const OTHER_DAY_TOLERANCE = 0.25;
/** Two trades of one share within half an hour count as "the same time". */
const SAME_TIME_MS = 30 * 60 * 1000;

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

/** A price at a time (epoch ms); for a daily close, the start of its date. */
interface PriceAt {
  at: number;
  price: number;
}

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
  private isins = new Map<string, SeriesEntry<SymbolRef | undefined>>();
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
    this.isins.clear();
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
        // Not covering a symbol (a mutual fund) is an answer, not a problem with the key or the service.
        this.finnhubIssue = e instanceof NotFoundError ? undefined : classifyFinnhubError(e);
        // fall through to Yahoo
      }
    }
    return this.yahoo.getQuote(ref.symbol, ref.market);
  }

  /**
   * Quote for checking a symbol from a file, with the listing's name. Yahoo first, unlike getQuote: Finnhub has no names,
   * and without one a reused symbol goes unnoticed. Finnhub is asked when Yahoo has no answer, because a holding can be
   * priced by either. Only when both say they do not know the symbol does it count as missing. Not cached.
   */
  async checkQuote(ref: SymbolRef): Promise<NamedQuote> {
    try {
      return await this.yahoo.getNamedQuote(ref.symbol, ref.market);
    } catch (e) {
      if (!this.finnhub.supports(ref.market)) throw e;
      return this.finnhub.getQuote(ref.symbol, ref.market).catch((f) => {
        // A rejected key never gives an answer, so then Yahoo's stands, as it does for the prices of holdings.
        const mayKnowIt = !(f instanceof NotFoundError) && classifyFinnhubError(f) !== 'rejected';
        throw saysMissing(e) && mayKnowIt ? f : e;
      });
    }
  }

  /**
   * The listing with this ISIN (Yahoo), or undefined when there is none. Listings found are kept for an hour. It goes
   * through the same back-off as quotes; like for quotes, whoever asks for many bounds how many run at once.
   */
  findIsin(isin: string): Promise<SymbolRef | undefined> {
    const id = isin.trim().toUpperCase();
    return this.cachedSeries(this.isins, id, this.historyTtl, () => this.yahoo.findIsin(id));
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
   * The spans are cached apart and neither stands in for the other: the day a one-month answer starts on is Yahoo's to
   * decide, and the 15D / 30D chart and status bar figure depend on it.
   */
  getHistory(ref: SymbolRef, span: HistorySpan = '1mo'): Promise<DailyClose[]> {
    const key = `h:${span}:${ref.market}:${normalizeSymbol(ref.symbol, ref.market)}`;
    return this.cachedSeries(this.history, key, this.historyTtl, () => this.fetchHistory(ref, span));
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
  ): Promise<T> {
    const entry = cache.get(key);
    if (entry && this.now() - entry.at < ttl) {
      if (entry.value) return Promise.resolve(entry.value);
      if (entry.promise) return entry.promise;
    }
    const stale = entry?.value;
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
    // NSE series is a close proxy for the chart, so use it when BSE history is too sparse, unless it is clearly another company.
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
      // Judged by the last month only, which both spans hold: they have to come to the same answer.
      const start = monthSpanStart(ref.market, this.now());
      const prices = (closes: DailyClose[]): PriceAt[] => closes.filter((c) => c.date >= start).map((c) => ({ at: Date.parse(c.date), price: c.close }));
      const today = (t: number) => localOf(t, istOffset).day * MS_DAY;
      if (await this.isAnotherShare(ref, prices(h), prices(nse), 0, today)) return h;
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
        const prices = (points: IntradayPoint[]): PriceAt[] => points.map((p) => ({ at: p.t, price: p.close }));
        if (nse.length > h.length && !(await this.isAnotherShare(ref, prices(h), prices(nse), SAME_TIME_MS, (t) => t))) return nse;
      } catch {
        // keep the sparse BSE series
      }
    }
    return h;
  }

  /**
   * Whether the NSE listing with the letters of a BSE one is clearly another company, judged by price: ZEAL is Zeal Aqua
   * on BSE and Zeal Global Services on NSE. The last trade both have at the same time (at most `sameMs` apart) decides;
   * without one, the BSE quote does. When there is nothing to compare the answer is no, because for nearly all shares
   * the NSE series is the right one and the BSE one next to useless. A price of 0 or below is nothing to compare.
   */
  private async isAnotherShare(bse: SymbolRef, own: PriceAt[], nse: PriceAt[], sameMs: number, timeOf: (t: number) => number): Promise<boolean> {
    const compare = ({ at, price }: PriceAt): { sameTime: boolean; differs: boolean } | undefined => {
      const other = nse.filter((p) => p.at <= at && p.price > 0).at(-1);
      if (!other || price <= 0) return undefined;
      const sameTime = at - other.at <= sameMs;
      return { sameTime, differs: Math.abs(other.price / price - 1) > (sameTime ? SAME_TIME_TOLERANCE : OTHER_DAY_TOLERANCE) };
    };
    const shared = own.map(compare).filter((c) => c?.sameTime).at(-1);
    if (shared) return shared.differs;
    try {
      const { price, time } = await this.getQuote(bse);
      return compare({ at: timeOf(time), price })?.differs ?? false;
    } catch {
      return false;
    }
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
