export type Market = 'NSE' | 'BSE' | 'US' | 'CRYPTO';
export type Currency = 'INR' | 'USD';
export type ProviderId = 'finnhub' | 'yahoo';

export const MARKETS: readonly Market[] = ['NSE', 'BSE', 'US', 'CRYPTO'];

export interface Holding {
  id: string;
  /** Bare symbol as typed by the user: RELIANCE, AAPL, BTC. */
  symbol: string;
  market: Market;
  quantity: number;
  /** Per-unit purchase price in the holding's native currency. */
  buyPrice: number;
  /** YYYY-MM-DD */
  buyDate?: string;
  /** Where an imported holding came from. Set on holdings read from a broker file; absent on hand-typed ones. */
  source?: HoldingSource;
}

export interface HoldingSource {
  /** Display name of the broker, e.g. "Fidelity". A later import from the same broker can replace its holdings. */
  broker: string;
  /** Tells accounts at one broker apart, e.g. "ROTH IRA". Never a full account number. */
  account?: string;
}

/** "Fidelity · ROTH IRA", or just "Fidelity" without an account; undefined for a hand-typed holding. */
export function holdingSourceText(h: Pick<Holding, 'source'>): string | undefined {
  if (!h.source) return undefined;
  return h.source.account ? `${h.source.broker} · ${h.source.account}` : h.source.broker;
}

export interface Quote {
  /** Bare symbol / provider symbol the quote was requested for. */
  symbol: string;
  price: number;
  /** Previous day close (24h-ago price for crypto). */
  prevClose: number;
  change: number;
  changePercent: number;
  currency: Currency;
  source: ProviderId;
  /** Quote time, epoch milliseconds. */
  time: number;
}

/** A US stock's pre-market or after-hours price (a display-only reading; never part of the totals or P/L). */
export interface ExtendedQuote {
  symbol: string;
  session: 'pre' | 'post';
  /** Last traded price in that session. */
  price: number;
  /** Last regular-session price it is compared with: the previous close for pre-market, today's (or the last session's) close for after hours. */
  reference: number;
  change: number;
  changePercent: number;
  currency: Currency;
  /** Time of the reading (the bar's time), epoch milliseconds. */
  time: number;
  /** The New York trading date the session belongs to, YYYY-MM-DD (the last weekday's while it is the weekend or night). */
  sessionDate: string;
}

export interface DailyClose {
  /** YYYY-MM-DD in the exchange's local time. */
  date: string;
  close: number;
}

/** How far back a daily history request reaches (a Yahoo `range` value). */
export type HistorySpan = '1mo' | '3mo';

/** One intraday bar close. */
export interface IntradayPoint {
  /** Bar start time, epoch milliseconds. */
  t: number;
  close: number;
}

/** Chart ranges offered by the panel. */
export type ChartRange = '1D' | '15D' | '30D';
export const CHART_RANGES: readonly ChartRange[] = ['1D', '15D', '30D'];
export const DEFAULT_CHART_RANGE: ChartRange = '30D';

export function isChartRange(v: unknown): v is ChartRange {
  return typeof v === 'string' && (CHART_RANGES as readonly string[]).includes(v);
}

export interface SymbolRef {
  symbol: string;
  market: Market;
}

export interface IndexDef {
  /** Yahoo symbol, e.g. ^NSEI or BTC-USD */
  symbol: string;
  name: string;
  region: 'India' | 'US' | 'Crypto';
  /** Quote currency for rows that are priced (coins); indices are plain levels and leave it out. */
  currency?: Currency;
}

export const INDICES: readonly IndexDef[] = [
  { symbol: '^NSEI', name: 'NIFTY 50', region: 'India' },
  { symbol: '^BSESN', name: 'SENSEX', region: 'India' },
  { symbol: '^NSEBANK', name: 'NIFTY BANK', region: 'India' },
  { symbol: '^GSPC', name: 'S&P 500', region: 'US' },
  { symbol: '^DJI', name: 'Dow Jones', region: 'US' },
  { symbol: '^IXIC', name: 'Nasdaq Composite', region: 'US' },
];

/** Major coins shown in the Crypto view's Markets table (Yahoo `X-USD`). */
export const COINS: readonly IndexDef[] = [
  { symbol: 'BTC-USD', name: 'BTC', region: 'Crypto', currency: 'USD' },
  { symbol: 'ETH-USD', name: 'ETH', region: 'Crypto', currency: 'USD' },
  { symbol: 'SOL-USD', name: 'SOL', region: 'Crypto', currency: 'USD' },
  { symbol: 'BNB-USD', name: 'BNB', region: 'Crypto', currency: 'USD' },
  { symbol: 'XRP-USD', name: 'XRP', region: 'Crypto', currency: 'USD' },
];

/** Resolves a watch-list market symbol (an index, or a coin in the Crypto view) to its definition. */
export function findMarketDef(symbol: string): IndexDef | undefined {
  return INDICES.find((i) => i.symbol === symbol) ?? COINS.find((c) => c.symbol === symbol);
}

export const FX_SYMBOL = 'USDINR=X';
