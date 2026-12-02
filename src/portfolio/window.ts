import { Currency, DailyClose, Holding, Quote } from '../types';
import { nativeCurrency } from '../symbols';
import { convert, FxRate } from './calc';
import { addDays, closeOnOrBefore } from './history';

/** One holding with what the windowed P/L needs: its live quote and its daily closes (either may be missing). */
export interface WindowHolding {
  holding: Holding;
  quote?: Quote;
  /** Daily closes, ascending by date. */
  closes?: readonly DailyClose[];
}

/** Change of the portfolio over the last N days, in the base currency. */
export interface WindowTotals {
  currency: Currency;
  days: number;
  /** Value at the start of the window (buy cost for holdings bought inside it). */
  start: number;
  /** Value now, from the live quotes. */
  current: number;
  change: number;
  /** change / start, as a percentage. */
  changePercent: number;
  /** Holdings included. */
  counted: number;
  /** Holdings left out (no quote, no history, or a missing FX rate). */
  skipped: number;
}

/** The window's first day: `days` calendar days before `today` (both YYYY-MM-DD). */
export function windowStartDate(today: string, days: number): string {
  return addDays(today, -days);
}

/** Whether the holding was bought after the window began, so it counts from its buy price instead of a daily close. */
export function boughtInWindow(h: Holding, windowStart: string): boolean {
  return h.buyDate !== undefined && h.buyDate > windowStart;
}

/**
 * Change over the last `days` days: current value against the value at the window start.
 *
 * - A holding's start value is quantity x its last daily close on or before `today - days`. When the history begins
 *   later than that (Yahoo's month of closes does not always reach back a full 30 days), the earliest close is used.
 * - A holding bought inside the window (buyDate after the window start) starts at quantity x buyPrice. It needs no
 *   history. A holding without a buyDate is treated as held for the whole window.
 * - The current value is quantity x the live quote price. Both ends are converted at the current USD -> INR rate,
 *   like the 15D / 30D chart, so the figure reflects asset performance only.
 * - Holdings without a quote, without the history they need, or needing a missing FX rate are left out and counted
 *   in `skipped`, so start and current always cover the same holdings.
 */
export function computeWindowTotals(
  items: readonly WindowHolding[],
  opts: { base: Currency; usdInr: FxRate; days: number; today: string },
): WindowTotals {
  const windowStart = windowStartDate(opts.today, opts.days);
  let start = 0;
  let current = 0;
  let counted = 0;
  let skipped = 0;
  for (const { holding: h, quote, closes } of items) {
    const fx = convert(1, nativeCurrency(h.market), opts.base, opts.usdInr);
    let startPrice: number | undefined;
    if (boughtInWindow(h, windowStart)) startPrice = h.buyPrice;
    else if (closes && closes.length > 0) startPrice = closeOnOrBefore(closes as DailyClose[], windowStart) ?? closes[0].close;
    if (!quote || fx === undefined || startPrice === undefined) {
      skipped++;
      continue;
    }
    start += h.quantity * startPrice * fx;
    current += h.quantity * quote.price * fx;
    counted++;
  }
  const change = current - start;
  return { currency: opts.base, days: opts.days, start, current, change, changePercent: start > 0 ? (change / start) * 100 : 0, counted, skipped };
}
