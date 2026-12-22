import { currencyLocale, currencySymbol, formatMoney, formatPercent, formatSignedMoney } from '../format';
import { HistorySeries } from '../portfolio/controller';
import { ChartRange } from '../types';

/** A stretch of the plotted line on one side of the baseline; `from`/`to` are fractional indexes into `values`. */
export interface ChartRun {
  from: number;
  to: number;
  /** True at or above the baseline (gain), false below it (loss). */
  gain: boolean;
}

export const RANGE_WORDS: Record<ChartRange, string> = { '1D': '1-day', '15D': '15-day', '30D': '30-day' };

/** Serializable chart model (1D / 15D / 30D) posted to the webview. */
export interface ChartModel {
  /** historyKey() of the data this chart was built for. */
  key: string;
  range: ChartRange;
  /** 'value' plots portfolio value; 'percent' plots P/L % (used when amounts are hidden). */
  mode: 'value' | 'percent';
  title: string;
  /** Short x-axis labels, e.g. "12 Oct" (daily) or "14:15" (1D). */
  labels: string[];
  values: number[];
  /** Tooltip heading per point, e.g. "Mon, 12 Oct 2026" or "Fri, 23 Oct, 14:15". */
  tooltipTitles: string[];
  /** Tooltip body lines per point. */
  tooltips: string[][];
  /** Whether the plotted line ended above (gain), below (loss) or at its start. */
  trend: 'gain' | 'loss' | 'neutral';
  /**
   * The break-even line the plotted values are compared with, one entry per point: 0 (%) in percent mode, the amount
   * invested at that point in value mode (it can change across the range when holdings have buy dates inside it).
   */
  baseline: number[];
  /** The line split at every break-even crossing, so the webview can colour it green above the baseline and red below. */
  runs: ChartRun[];
  axis: { kind: 'money' | 'percent'; symbol?: string; locale?: string };
  /** P/L at the last point, formatted, for the dimension line beside the plot. No amount when amounts are hidden. */
  pnl?: { percent: string; amount?: string };
  /** Shown instead of the chart when there is nothing to plot. */
  message?: string;
  errors: string[];
}

/**
 * Splits the line at the points where it crosses the baseline. Crossings are interpolated linearly between the two
 * neighbouring points, so the colour changes exactly where the line crosses rather than at a data point.
 */
export function chartRuns(values: number[], baseline: number[]): ChartRun[] {
  if (values.length === 0) return [];
  const diff = values.map((v, i) => v - baseline[i]);
  const runs: ChartRun[] = [];
  let from = 0;
  let gain = diff[0] >= 0;
  for (let i = 0; i < diff.length - 1; i++) {
    const nextGain = diff[i + 1] >= 0;
    if (nextGain === gain) continue;
    // The signs differ, so the denominator is never zero.
    const at = i + diff[i] / (diff[i] - diff[i + 1]);
    runs.push({ from, to: at, gain });
    from = at;
    gain = nextGain;
  }
  runs.push({ from, to: diff.length - 1, gain });
  return runs;
}

/** Created on first use: building an Intl.DateTimeFormat costs several milliseconds, which must not be paid at extension startup. */
export function dateFmt(opts: Intl.DateTimeFormatOptions): (date: string) => string {
  let f: Intl.DateTimeFormat | undefined;
  return (date) => (f ??= new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: 'UTC' })).format(new Date(`${date}T00:00:00Z`));
}
/** "12 Oct" for a YYYY-MM-DD date. */
export const shortDate = dateFmt({ day: 'numeric', month: 'short' });
/** "Mon, 12 Oct 2026" for a YYYY-MM-DD date. */
export const longDate = dateFmt({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

export interface ChartModelOptions {
  /** IANA timezone for intraday labels. Defaults to the host's local timezone. */
  timeZone?: string;
}

export function buildChartModel(series: HistorySeries, key: string, opts: ChartModelOptions = {}): ChartModel {
  const intraday = series.range === '1D';
  const timeOnly = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: opts.timeZone });
  const dateTime = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: opts.timeZone });
  const hide = series.hideAmounts;
  const cur = series.baseCurrency;
  const mode: ChartModel['mode'] = hide ? 'percent' : 'value';
  const base: ChartModel = {
    key,
    range: series.range,
    mode,
    title: hide ? `${RANGE_WORDS[series.range]} P/L %` : `${RANGE_WORDS[series.range]} portfolio value (${currencySymbol(cur)} ${cur})`,
    labels: [],
    values: [],
    tooltipTitles: [],
    tooltips: [],
    trend: 'neutral',
    baseline: [],
    runs: [],
    axis: hide ? { kind: 'percent' } : { kind: 'money', symbol: currencySymbol(cur), locale: currencyLocale(cur) },
    errors: series.errors,
  };
  if (series.points.length === 0) {
    return { ...base, message: series.errors.length > 0 ? 'Could not load price history.' : 'No price history available.' };
  }

  const pts = series.points;
  base.labels = pts.map((p) => (intraday && p.time !== undefined ? timeOnly.format(p.time) : shortDate(p.date)));
  base.tooltipTitles = pts.map((p) => (intraday && p.time !== undefined ? dateTime.format(p.time) : longDate(p.date)));
  base.values = pts.map((p) => (hide ? p.pnlPercent : p.value));
  base.tooltips = pts.map((p) =>
    hide ? [`P/L: ${formatPercent(p.pnlPercent)}`] : [`Value: ${formatMoney(p.value, cur)}`, `P/L: ${formatSignedMoney(p.pnl, cur)} (${formatPercent(p.pnlPercent)})`],
  );
  base.baseline = pts.map((p) => (hide ? 0 : p.invested));
  base.runs = chartRuns(base.values, base.baseline);
  const end = pts[pts.length - 1];
  base.pnl = { percent: formatPercent(end.pnlPercent), ...(hide ? {} : { amount: formatSignedMoney(end.pnl, cur) }) };
  const first = base.values[0];
  const last = base.values[base.values.length - 1];
  const delta = Math.round((last - first) * 100) / 100;
  base.trend = delta > 0 ? 'gain' : delta < 0 ? 'loss' : 'neutral';
  return base;
}
