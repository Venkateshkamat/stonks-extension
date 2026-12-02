/**
 * US pre-market and after-hours timing, in Eastern time (see hours.ts for the DST rules). Pure: every function takes
 * the time it should reason about, so tests drive it with a fake clock.
 *
 * Sessions per weekday: pre-market 04:00-09:30, regular 09:30-16:00, after hours 16:00-20:00 (ET). Yahoo reports the
 * real windows of a day (early closes included) in `meta.tradingPeriods` / `currentTradingPeriod`; those are used
 * when given, and these standard hours otherwise. Holidays are not modelled (as in hours.ts).
 */
import { easternOffsetMs, epochOf, isWeekday, localOf, MS_DAY, nextWeekday, prevWeekday } from './hours';

export type ExtendedPhase = 'pre' | 'regular' | 'post';

/** Half-open [start, end) window, epoch ms. */
export interface Window {
  start: number;
  end: number;
}

export interface SessionWindows {
  pre: Window;
  regular: Window;
  post: Window;
}

/** The standard windows of the ET trading day `day` (days since 1970-01-01 in New York's calendar). */
export function standardWindows(day: number): SessionWindows {
  const at = (h: number, m = 0) => epochOf(day, h * 60 + m, easternOffsetMs);
  return {
    pre: { start: at(4), end: at(9, 30) },
    regular: { start: at(9, 30), end: at(16) },
    post: { start: at(16), end: at(20) },
  };
}

export interface ExtendedTiming {
  phase: ExtendedPhase;
  /** ET trading day (days since epoch) the phase belongs to: today while pre / regular / the evening, else the last session's day. */
  day: number;
  /** YYYY-MM-DD of `day`. */
  date: string;
  windows: SessionWindows;
}

export function dateOfDay(day: number): string {
  return new Date(day * MS_DAY).toISOString().slice(0, 10);
}

/**
 * Which US session is relevant at `t`:
 *  - a weekday from 04:00 ET: pre-market until 09:30, regular until 16:00, then after hours (until the next session's
 *    pre-market starts, so the evening, the night and the weekend all show the last after-hours price);
 *  - a weekday before 04:00, and weekends: after hours of the previous weekday's session.
 * `windowsFor` supplies a day's windows (Yahoo's, say); the default is the standard hours.
 */
export function extendedTimingAt(t: number, windowsFor: (day: number) => SessionWindows = standardWindows): ExtendedTiming {
  const { day, dow } = localOf(t, easternOffsetMs);
  if (isWeekday(dow)) {
    const w = windowsFor(day);
    if (t >= w.pre.start) {
      const phase: ExtendedPhase = t < w.regular.start ? 'pre' : t < w.regular.end ? 'regular' : 'post';
      return { phase, day, date: dateOfDay(day), windows: w };
    }
  }
  const last = prevWeekday(day);
  return { phase: 'post', day: last, date: dateOfDay(last), windows: windowsFor(last) };
}

/** "17:42 ET" */
export function formatEtTime(t: number): string {
  const { minute } = localOf(t, easternOffsetMs);
  const hh = String(Math.floor(minute / 60)).padStart(2, '0');
  const mm = String(minute % 60).padStart(2, '0');
  return `${hh}:${mm} ET`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Fri" for an ET trading date (YYYY-MM-DD). */
export function weekdayOfDate(date: string): string {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

/** Today's date in New York (YYYY-MM-DD). */
export function easternDate(t: number): string {
  return dateOfDay(localOf(t, easternOffsetMs).day);
}

/** The next 04:00 ET weekday pre-market start strictly after `t`. */
export function nextPreMarketStart(t: number): number {
  const { day, dow } = localOf(t, easternOffsetMs);
  if (isWeekday(dow)) {
    const today = standardWindows(day).pre.start;
    if (t < today) return today;
  }
  return standardWindows(nextWeekday(day)).pre.start;
}
