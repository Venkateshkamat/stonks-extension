import { Currency, DailyClose, ExtendedQuote, HistorySpan, IntradayPoint, Market, Quote } from '../types';
import { yahooSymbol } from '../symbols';
import { FetchFn, getJson, NotFoundError } from './http';
import { dateOfDay, extendedTimingAt, SessionWindows, standardWindows, Window } from './extended';
import { easternOffsetMs, istOffset, localOf, MS_DAY, prevWeekday } from './hours';
import { QuoteProvider } from './provider';

// Yahoo rejects curl-like and (inconsistently) full Chrome user agents with 429;
// a short Mozilla UA is accepted reliably.
export const YAHOO_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const BASE_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/';

/**
 * The first date (in the market's own calendar) that a `range=1mo` answer requested at `at` is sure to reach back to.
 *
 * Yahoo starts such an answer a calendar month before the request (crypto) or before the last session (stocks, so after
 * a weekend up to days earlier), and US stocks the day after that. Whose calendar counts and how a month is taken off
 * the 31st is not known. The day after the latest of today's possible starts was in every answer seen so far, so cutting
 * any longer series here gives what a one-month series cut here holds. (If a month off the 31st overflowed into the next
 * month and counted from the last session, a one-month answer could start a day or two later early on 1 April.)
 */
export function monthSpanStart(market: Market, at: number): string {
  const offset = market === 'US' ? easternOffsetMs : market === 'CRYPTO' ? () => 0 : istOffset;
  const starts = [localOf(at, offset).day, Math.floor(at / MS_DAY)].map((day) => {
    const d = new Date(day * MS_DAY);
    d.setUTCMonth(d.getUTCMonth() - 1); // 31 March becomes "31 February" = 3 March, the later of the possible answers
    return d.getTime() / MS_DAY;
  });
  return dateOfDay(Math.max(...starts) + 1);
}

interface YahooMeta {
  currency?: string;
  regularMarketPrice?: number;
  regularMarketChangePercent?: number;
  regularMarketTime?: number;
  chartPreviousClose?: number;
  previousClose?: number;
  gmtoffset?: number;
  hasPrePostMarketData?: boolean;
  currentTradingPeriod?: YahooPeriods;
  /** Per-day windows: each list holds one single-element list per day. */
  tradingPeriods?: Partial<Record<'pre' | 'regular' | 'post', Array<Array<YahooPeriod>>>>;
}

interface YahooPeriod {
  start?: number;
  end?: number;
}

type YahooPeriods = Partial<Record<'pre' | 'regular' | 'post', YahooPeriod>>;

interface YahooResult {
  meta?: YahooMeta;
  timestamp?: number[];
  indicators?: { quote?: Array<{ close?: Array<number | null> }> };
}

interface YahooResponse {
  chart?: {
    result?: YahooResult[] | null;
    error?: { code?: string; description?: string } | null;
  };
}

function extractResult(json: unknown, rawSymbol: string): YahooResult {
  const chart = (json as YahooResponse)?.chart;
  const err = chart?.error;
  if (err) {
    if (err.code === 'Not Found') throw new NotFoundError(`${rawSymbol}: no data found`);
    throw new Error(`Yahoo error for ${rawSymbol}: ${err.description ?? err.code ?? 'unknown'}`);
  }
  const result = chart?.result?.[0];
  if (!result) throw new NotFoundError(`${rawSymbol}: no data found`);
  return result;
}

/**
 * Field semantics (verified live against range=1d):
 *  - regularMarketPrice: last regular-session price.
 *  - chartPreviousClose with range=1d: the previous trading day's close for
 *    equities/indices/FX. With longer ranges (e.g. 1mo) it is the close BEFORE
 *    the range start, so quotes must always use range=1d.
 *  - Crypto trades 24/7: chartPreviousClose is a UTC-midnight reference, whereas
 *    regularMarketChangePercent is the rolling 24h change Yahoo displays, so for
 *    crypto the previous price is derived from the percentage.
 */
export function parseYahooQuote(json: unknown, rawSymbol: string, isCrypto: boolean): Quote {
  const meta = extractResult(json, rawSymbol).meta;
  const price = meta?.regularMarketPrice;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    throw new Error(`Yahoo returned no price for ${rawSymbol}`);
  }
  const pct = meta?.regularMarketChangePercent;
  const impliedPrev =
    typeof pct === 'number' && Number.isFinite(pct) && pct > -100 ? price / (1 + pct / 100) : undefined;
  const reference = meta?.chartPreviousClose ?? meta?.previousClose;
  let prev: number;
  if (isCrypto) prev = impliedPrev ?? reference ?? price;
  else prev = reference ?? impliedPrev ?? price;
  const change = price - prev;
  const currency: Currency = meta?.currency === 'INR' ? 'INR' : 'USD';
  return {
    symbol: rawSymbol,
    price,
    prevClose: prev,
    change,
    changePercent: prev > 0 ? (change / prev) * 100 : 0,
    currency,
    source: 'yahoo',
    time: (meta?.regularMarketTime ?? Math.floor(Date.now() / 1000)) * 1000,
  };
}

const isPeriod = (p: YahooPeriod | undefined): p is Required<YahooPeriod> =>
  !!p && typeof p.start === 'number' && typeof p.end === 'number' && Number.isFinite(p.start) && Number.isFinite(p.end) && p.end > p.start;

const toWindow = (p: Required<YahooPeriod>): Window => ({ start: p.start * 1000, end: p.end * 1000 });

/** Every session's pre / regular / post windows Yahoo reported (tradingPeriods plus currentTradingPeriod), oldest first, one per day. */
function yahooSessions(meta: YahooMeta | undefined): SessionWindows[] {
  const byStart = new Map<number, SessionWindows>();
  const add = (pre?: YahooPeriod, regular?: YahooPeriod, post?: YahooPeriod) => {
    if (isPeriod(pre) && isPeriod(regular) && isPeriod(post)) byStart.set(pre.start, { pre: toWindow(pre), regular: toWindow(regular), post: toWindow(post) });
  };
  const tp = meta?.tradingPeriods;
  const days = tp?.regular?.length ?? 0;
  for (let i = 0; i < days; i++) add(tp?.pre?.[i]?.[0], tp?.regular?.[i]?.[0], tp?.post?.[i]?.[0]);
  const cur = meta?.currentTradingPeriod;
  add(cur?.pre, cur?.regular, cur?.post);
  return [...byStart.values()].sort((a, b) => a.pre.start - b.pre.start);
}

const inWindow = (t: number, w: Window): boolean => t >= w.start && t < w.end;

/** Closing prints can be reported a few minutes after 16:00. */
const CLOSE_GRACE_MS = 10 * 60_000;

/**
 * The pre-market / after-hours price relevant at `now`, or undefined when there is none: during the regular session,
 * for a stock without extended trading data, or when Yahoo has no trade in the relevant window. Parsed from a
 * `range=5d&interval=5m&includePrePost=true` response, which holds the last five sessions with their own windows:
 *  - the session is the latest one in the data whose pre-market has started by `now`. Before its open that is
 *    pre-market; after its close it is after hours, which therefore also covers the night, the weekend and holidays
 *    (the most recent session that exists, whatever the calendar says). Without reported windows, standard ET hours
 *    and the previous weekday are assumed;
 *  - the price is the last non-null bar close inside that session's pre (04:00-09:30 ET) or post (16:00-20:00 ET) window;
 *  - the reference is the last regular-session price: for after hours the session's close (regularMarketPrice when
 *    its time belongs to the session, else the session's last regular bar); for pre-market the previous session's close
 *    (regularMarketPrice when its time is before today's open and not older than that session, else its last regular
 *    bar). chartPreviousClose is not used: with range=5d it is the close before the range start.
 */
export function parseYahooExtended(json: unknown, rawSymbol: string, now: number): ExtendedQuote | undefined {
  const result = extractResult(json, rawSymbol);
  const meta = result.meta;
  if (meta?.hasPrePostMarketData === false) return undefined;

  const sessions = yahooSessions(meta);
  let session: SessionWindows;
  let previous: SessionWindows | undefined;
  if (sessions.length > 0) {
    let idx = -1;
    sessions.forEach((w, i) => {
      if (w.pre.start <= now) idx = i;
    });
    if (idx < 0) return undefined;
    session = sessions[idx];
    previous = sessions[idx - 1];
  } else {
    const timing = extendedTimingAt(now);
    session = timing.windows;
    previous = standardWindows(prevWeekday(timing.day));
  }
  const phase: 'pre' | 'regular' | 'post' = now < session.regular.start ? 'pre' : now < session.regular.end ? 'regular' : 'post';
  if (phase === 'regular') return undefined;
  const window = phase === 'pre' ? session.pre : session.post;

  const ts = result.timestamp ?? [];
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const lastIn = (w: Window): { close: number; t: number } | undefined => {
    let found: { close: number; t: number } | undefined;
    for (let i = 0; i < ts.length; i++) {
      const c = closes[i];
      const t = ts[i] * 1000;
      if (typeof c === 'number' && Number.isFinite(c) && c > 0 && inWindow(t, w) && (!found || t >= found.t)) found = { close: c, t };
    }
    return found;
  };
  const reading = lastIn(window);
  if (!reading) return undefined;

  const regularPrice = meta?.regularMarketPrice;
  const regularTime = typeof meta?.regularMarketTime === 'number' ? meta.regularMarketTime * 1000 : undefined;
  const validPrice = typeof regularPrice === 'number' && Number.isFinite(regularPrice) && regularPrice > 0 && regularTime !== undefined;
  let reference: number | undefined;
  if (phase === 'pre') {
    const isLastClose = validPrice && regularTime! < session.regular.start && (!previous || regularTime! >= previous.regular.start);
    reference = isLastClose ? regularPrice : previous ? lastIn(previous.regular)?.close : undefined;
  } else {
    const isClose = validPrice && regularTime! >= session.regular.start && regularTime! < session.regular.end + CLOSE_GRACE_MS;
    reference = isClose ? regularPrice : lastIn(session.regular)?.close;
  }
  if (typeof reference !== 'number' || !Number.isFinite(reference) || reference <= 0) return undefined;

  const change = reading.close - reference;
  return {
    symbol: rawSymbol,
    session: phase,
    price: reading.close,
    reference,
    change,
    changePercent: (change / reference) * 100,
    currency: 'USD',
    time: reading.t,
    sessionDate: dateOfDay(localOf(session.pre.start, easternOffsetMs).day),
  };
}

function toDate(tsSeconds: number, gmtoffset: number): string {
  return new Date((tsSeconds + gmtoffset) * 1000).toISOString().slice(0, 10);
}

/** Daily closes with null entries skipped; dates are in the exchange's local time. */
export function parseYahooHistory(json: unknown, rawSymbol: string): DailyClose[] {
  const result = extractResult(json, rawSymbol);
  const ts = result.timestamp ?? [];
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const offset = result.meta?.gmtoffset ?? 0;
  const byDate = new Map<string, number>();
  for (let i = 0; i < ts.length; i++) {
    const c = closes[i];
    if (typeof c === 'number' && Number.isFinite(c)) byDate.set(toDate(ts[i], offset), c);
  }
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, close]) => ({ date, close }));
}

/** Intraday bar closes (epoch ms) with null bars skipped, ascending and de-duplicated by time. */
export function parseYahooIntraday(json: unknown, rawSymbol: string): IntradayPoint[] {
  const result = extractResult(json, rawSymbol);
  const ts = result.timestamp ?? [];
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const byTime = new Map<number, number>();
  for (let i = 0; i < ts.length; i++) {
    const c = closes[i];
    if (typeof c === 'number' && Number.isFinite(c) && typeof ts[i] === 'number') byTime.set(ts[i] * 1000, c);
  }
  return [...byTime.entries()].sort(([a], [b]) => a - b).map(([t, close]) => ({ t, close }));
}

export class YahooProvider implements QuoteProvider {
  readonly id = 'yahoo' as const;

  constructor(private readonly fetchFn: FetchFn) {}

  supports(_market: Market): boolean {
    return true;
  }

  getQuote(symbol: string, market: Market): Promise<Quote> {
    return this.getQuoteRaw(yahooSymbol(symbol, market), market === 'CRYPTO');
  }

  /** Quote for an arbitrary Yahoo symbol (indices, FX). */
  async getQuoteRaw(rawSymbol: string, isCrypto = false): Promise<Quote> {
    const json = await this.fetchChart(rawSymbol, '1d');
    return parseYahooQuote(json, rawSymbol, isCrypto);
  }

  /** Daily closes over `span` (about one month or three). */
  async getHistory(symbol: string, market: Market, span: HistorySpan = '1mo'): Promise<DailyClose[]> {
    const raw = yahooSymbol(symbol, market);
    const json = await this.fetchChart(raw, span);
    return parseYahooHistory(json, raw);
  }

  /** ~5 trading days of 15-minute bars (the last 24h is cut from this; the older bars seed forward-fill). */
  getIntraday(symbol: string, market: Market): Promise<IntradayPoint[]> {
    return this.getIntradayRaw(yahooSymbol(symbol, market));
  }

  async getIntradayRaw(rawSymbol: string): Promise<IntradayPoint[]> {
    const json = await this.fetchChart(rawSymbol, '5d', '15m');
    return parseYahooIntraday(json, rawSymbol);
  }

  /** Pre-market / after-hours price of a US stock (see parseYahooExtended); `now` picks the session among the last five (range=5d, so a night, weekend or holiday still finds the last session). */
  async getExtended(symbol: string, market: Market, now: number): Promise<ExtendedQuote | undefined> {
    const raw = yahooSymbol(symbol, market);
    const url = `${BASE_URL}${encodeURIComponent(raw)}?range=5d&interval=5m&includePrePost=true`;
    const json = await getJson(url, this.fetchFn, { 'User-Agent': YAHOO_USER_AGENT, Accept: 'application/json' });
    return parseYahooExtended(json, raw, now);
  }

  private fetchChart(rawSymbol: string, range: '1d' | '5d' | HistorySpan, interval: '1d' | '15m' = '1d'): Promise<unknown> {
    const url = `${BASE_URL}${encodeURIComponent(rawSymbol)}?range=${range}&interval=${interval}`;
    return getJson(url, this.fetchFn, { 'User-Agent': YAHOO_USER_AGENT, Accept: 'application/json' });
  }
}
