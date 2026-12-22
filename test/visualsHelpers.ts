/** Fixtures for the visuals tests: holdings, snapshots, daily closes and a fake Yahoo that records what is asked. */
import { buildSnapshot, DailyHistory, FetchedData, PortfolioSnapshot } from '../src/portfolio/controller';
import { FetchFn } from '../src/market/http';
import { DEFAULT_SETTINGS, Settings } from '../src/settings';
import { marketGroup, nativeCurrency, PortfolioGroup, symbolKey } from '../src/symbols';
import { DailyClose, Holding, Market, Quote } from '../src/types';

export const utc = (s: string): number => Date.parse(`${s}Z`);
/** Tue 2026-10-27 noon UTC. */
export const NOW = utc('2026-10-27T12:00:00');

export function hold(symbol: string, market: Market, quantity = 1, buyPrice = 100, buyDate?: string, id = `${market}:${symbol}:${quantity}:${buyPrice}`): Holding {
  return { id, symbol, market, quantity, buyPrice, ...(buyDate ? { buyDate } : {}) };
}

export const closes = (pairs: Array<[string, number]>): DailyClose[] => pairs.map(([date, close]) => ({ date, close }));

/** Consecutive dates ending at `end`, oldest first; weekdays only unless `everyDay`. */
export function datesEndingAt(end: string, days: number, everyDay = false): string[] {
  const out: string[] = [];
  const d = new Date(`${end}T00:00:00Z`);
  for (let i = 0; i < days; i++, d.setUTCDate(d.getUTCDate() - 1)) {
    if (everyDay || (d.getUTCDay() !== 0 && d.getUTCDay() !== 6)) out.unshift(d.toISOString().slice(0, 10));
  }
  return out;
}

/** [price, previous close] by holding; unlisted holdings get no quote. */
export function snapshot(
  holdings: Holding[],
  prices: (h: Holding) => [number, number] | undefined,
  settings: Partial<Settings> = {},
  data: Partial<FetchedData> = {},
  loading = false,
): PortfolioSnapshot {
  const quotes = new Map<string, Quote>();
  for (const h of holdings) {
    const p = prices(h);
    if (!p) continue;
    const [price, prevClose] = p;
    const change = price - prevClose;
    quotes.set(h.id, { symbol: h.symbol, price, prevClose, change, changePercent: (change / prevClose) * 100, currency: nativeCurrency(h.market), source: 'yahoo', time: NOW });
  }
  return buildSnapshot(
    holdings,
    { quotes, quoteErrors: new Map(), fx: { rate: 80, stale: false }, indices: [], lastUpdated: NOW, ...data },
    { ...DEFAULT_SETTINGS, ...settings },
    loading,
  );
}

export function dailyHistory(holdings: Holding[], group: PortfolioGroup, series: (h: Holding) => DailyClose[] | undefined, errors: string[] = []): DailyHistory {
  const inGroup = holdings.filter((h) => marketGroup(h.market) === group);
  const map = new Map<string, DailyClose[]>();
  for (const h of inGroup) {
    const c = series(h);
    if (c) map.set(symbolKey(h), c);
  }
  return { holdings: inGroup, closes: map, errors, usdInr: 80 };
}

export interface FakeYahoo {
  fetch: FetchFn;
  calls: string[];
  /** History requests of a span (all symbols, or one Yahoo symbol). */
  count(range: '1mo' | '3mo', symbol?: string): number;
  /** Responds 500 while this returns true. */
  fail: (url: string) => boolean;
  /** While set, history requests wait for release(). */
  holdHistory: boolean;
  release(): Promise<void>;
  /**
   * Where daily history answers start (see historyDates); a day then has the same close, different from its neighbours',
   * whenever it is asked for. Unset: 31 or 92 plain days.
   */
  startRule?: StartRule;
  clock: { t: number };
}

/**
 * How far back a `range=Nmo` answer reaches: N calendar months before
 * - 'session': the last session that has begun, which Indian stocks include and US ones start the day after; crypto counts
 *   from today. This is what real answers show: the fixtures (Monday 2026-10-26 03:23 UTC, last session Friday the 23rd)
 *   begin on 09-23 for RELIANCE.NS, 09-24 for AAPL and 09-26 for BTC-USD.
 * - 'calendar': today in the market's calendar, that day included. Not what Yahoo was seen to do, but nothing may depend
 *   on the difference.
 */
export type StartRule = 'session' | 'calendar';
export const START_RULES: readonly StartRule[] = ['session', 'calendar'];

const ZONES = { IN: { timeZone: 'Asia/Kolkata', open: '09:15' }, US: { timeZone: 'America/New_York', open: '09:30' }, C: { timeZone: 'UTC', open: '00:00' } };
const clocks = Object.fromEntries(
  Object.values(ZONES).map(({ timeZone }) => [timeZone, new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' })]),
);

/** The dates of the bars (sessions begun by `at`) in an answer for a Yahoo symbol, oldest first. */
export function historyDates(symbol: string, months: number, at: number, rule: StartRule): string[] {
  const kind = symbol.endsWith('-USD') ? 'C' : /\.(NS|BO)$/.test(symbol) ? 'IN' : 'US';
  const [today, time] = clocks[ZONES[kind].timeZone].format(at).split(' ');
  const bars = datesEndingAt(today, 105, kind === 'C').filter((d) => d < today || time >= ZONES[kind].open);
  const [y, m, d] = (rule === 'session' ? bars[bars.length - 1] : today).split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m - months, 0)).getUTCDate();
  const start = new Date(Date.UTC(y, m - 1 - months, Math.min(d, lastDay))).toISOString().slice(0, 10);
  return bars.filter((date) => (rule === 'session' && kind === 'US' ? date > start : date >= start));
}

const closeOn = (symbol: string, date: string): number => 60 + ((Math.floor(Date.parse(date) / 86_400_000) * 37 + symbol.charCodeAt(0) * 11) % 101);

/** Lets pending promise continuations run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 40; i++) await new Promise<void>((r) => setImmediate(r));
}

export function fakeYahoo(): FakeYahoo {
  const calls: string[] = [];
  const held: Array<() => void> = [];
  const chart = (url: string): unknown => {
    const [, raw, range, interval] = /chart\/([^?]+)\?range=(\w+)&interval=(\w+)/.exec(url)!;
    const symbol = decodeURIComponent(raw);
    const currency = /\.(NS|BO)$|^USDINR/.test(symbol) ? 'INR' : 'USD';
    const fx = symbol.startsWith('USDINR');
    const price = fx ? 80 : 110;
    const meta = { currency, gmtoffset: 0, regularMarketPrice: price, chartPreviousClose: fx ? 80 : 100, regularMarketTime: Math.floor(api.clock.t / 1000) };
    let timestamp: number[];
    if (api.startRule && interval === '1d' && range !== '1d') {
      const dates = historyDates(symbol, range === '3mo' ? 3 : 1, api.clock.t, api.startRule);
      return { chart: { result: [{ meta, timestamp: dates.map((d) => utc(`${d}T12:00:00`) / 1000), indicators: { quote: [{ close: dates.map((d) => closeOn(symbol, d)) }] } }], error: null } };
    }
    if (interval === '1d' && range !== '1d') {
      const today = new Date(api.clock.t).toISOString().slice(0, 10);
      timestamp = datesEndingAt(today, range === '3mo' ? 92 : 31, symbol.endsWith('-USD')).map((d) => utc(`${d}T12:00:00`) / 1000);
    } else {
      timestamp = Array.from({ length: 20 }, (_, i) => Math.floor(api.clock.t / 1000) - (20 - i) * 900);
    }
    const close = timestamp.map((_, i) => price - (timestamp.length - 1 - i) * (fx ? 0 : 0.5));
    return { chart: { result: [{ meta, timestamp, indicators: { quote: [{ close }] } }], error: null } };
  };
  const api: FakeYahoo = {
    calls,
    clock: { t: NOW },
    fail: () => false,
    holdHistory: false,
    count: (range, symbol) => calls.filter((c) => c.includes(`range=${range}&`) && (!symbol || c.includes(`/chart/${encodeURIComponent(symbol)}?`))).length,
    async release() {
      api.holdHistory = false;
      held.splice(0).forEach((go) => go());
      await settle();
    },
    fetch: (async (url: string) => {
      calls.push(url);
      if (api.holdHistory && /range=(1mo|3mo)/.test(url)) await new Promise<void>((r) => held.push(r));
      const bad = api.fail(url);
      return { ok: !bad, status: bad ? 500 : 200, statusText: bad ? 'ERR' : 'OK', json: async () => chart(url) } as unknown as Response;
    }) as unknown as FetchFn,
  };
  return api;
}
