/** Pure day-by-day maths behind the history visuals: what the portfolio was worth and what it gained each day. */
import { DailyClose, Holding } from '../types';
import { addDays, closeOnOrBefore } from './history';

/** One lot with its symbol's closes (ascending by date, not empty) and the rate from its currency to the base one. */
export interface DailyLot {
  holding: Holding;
  closes: readonly DailyClose[];
  fx: number;
}

export interface DayPoint {
  /** YYYY-MM-DD */
  date: string;
  /** Portfolio value in the base currency. */
  total: number;
  /** Value of each lot, in the order given; 0 while it is not counted. */
  values: number[];
  /** Profit or loss made on this day, in the base currency. Undefined when there is nothing earlier to compare with. */
  change?: number;
  /** `change` as a percentage of the money at work that day. Present iff `change` is. */
  percent?: number;
}

export interface DailyOptions {
  /** Calendar days ending at `today`, inclusive. */
  days: number;
  /** YYYY-MM-DD; defaults to the latest date in the data. */
  today?: string;
}

/**
 * The portfolio day by day over the window.
 *
 * - A lot counts from its buy date (no buy date = always), from the first day there is a close for it, and is valued at
 *   its last close on or before each day.
 * - The change for a day is the profit and loss of that day against the previous date in the data: close against close
 *   for lots already counted; close against buy price on the day a purchase is first counted, so that buying never
 *   looks like a gain. A lot whose history merely starts later (no purchase in the window) joins with no change.
 * - Percent = change / (value the day before + cost of the lots bought that day).
 * - Dates are the union of all closes, but a date on which every counted lot is only forward-filled (and nothing was
 *   bought) is left out.
 * - The window's first day needs an earlier date to compare with; without one it has no change.
 */
export function dailyPoints(lots: readonly DailyLot[], opts: DailyOptions): DayPoint[] {
  const dates = new Set<string>();
  for (const l of lots) for (const c of l.closes) dates.add(c.date);
  if (dates.size === 0) return [];
  const sorted = [...dates].sort();
  const today = opts.today ?? sorted[sorted.length - 1];
  const start = addDays(today, -(opts.days - 1));
  const traded = lots.map((l) => new Set(l.closes.map((c) => c.date)));

  const out: DayPoint[] = [];
  let prevDate: string | undefined;
  let prev: Array<number | undefined> = lots.map(() => undefined); // close each counted lot had the date before
  for (const date of sorted) {
    if (date > today) break;
    const closes = lots.map((l) => (l.holding.buyDate && l.holding.buyDate > date ? undefined : closeOnOrBefore(l.closes as DailyClose[], date)));
    if (date >= start) {
      let total = 0;
      let change = 0;
      let capital = 0;
      let moved = false;
      let counted = false;
      const values = lots.map((l, i) => {
        const close = closes[i];
        if (close === undefined) return 0;
        const { quantity, buyPrice, buyDate } = l.holding;
        const value = quantity * close * l.fx;
        total += value;
        counted = true;
        const before = prev[i];
        if (before !== undefined) {
          capital += quantity * before * l.fx;
          change += quantity * (close - before) * l.fx;
          if (traded[i].has(date)) moved = true;
        } else if (buyDate !== undefined && prevDate !== undefined && (buyDate > prevDate || buyDate >= start)) {
          capital += quantity * buyPrice * l.fx;
          change += quantity * (close - buyPrice) * l.fx;
          moved = true;
        } else if (traded[i].has(date)) {
          moved = true; // joins at its first close with no change
        }
        return value;
      });
      if (counted && moved) {
        const point: DayPoint = { date, total, values };
        if (prevDate !== undefined && capital > 0) {
          point.change = change;
          point.percent = (change / capital) * 100;
        }
        out.push(point);
      }
    }
    prev = closes;
    prevDate = date;
  }
  return out;
}

/** 0 for Monday ... 6 for Sunday. */
export function weekdayIndex(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** The largest fall from a peak of the compounded daily percent series (0 or negative, in %). */
export function deepestDip(percents: readonly number[]): number {
  let level = 1;
  let peak = 1;
  let worst = 0;
  for (const p of percents) {
    level *= 1 + p / 100;
    peak = Math.max(peak, level);
    worst = Math.min(worst, (level / peak - 1) * 100);
  }
  return worst;
}
