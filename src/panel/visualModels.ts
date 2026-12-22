/**
 * Builds the view model of each visual. One builder per visual, run only for the ids asked for; the quote-based ones
 * are recomputed with every snapshot, the history-based ones are memoised in a HistoryModels instance that lives as
 * long as the data it was built from. All formatting happens here so the webview stays dumb, and with hideAmounts
 * no quantity, price or money figure goes into any field. Shares and percentages are posted with only the decimals that
 * are displayed: exact ones, divided by the prices, would give the quantities away.
 */
import { currencyLocale, currencySymbol, formatMoney, formatPercent, formatSignedMoney } from '../format';
import { HoldingRow } from '../portfolio/controller';
import { convert } from '../portfolio/calc';
import { monthSpanStart } from '../market/yahoo';
import { DailyLot, dailyPoints, DayPoint, deepestDip, weekdayIndex } from '../portfolio/daily';
import { addDays } from '../portfolio/history';
import { nativeCurrency, PortfolioGroup, symbolKey } from '../symbols';
import { Currency, DailyClose, HistorySpan, Holding, Market } from '../types';
import { dateFmt, longDate, shortDate } from './chartModel';
import { CalendarDay, CalendarData, Column, Slice, SparkRow, Stat, ValueAxis, VisualData, VisualId, VisualItem, VISUALS } from './visuals';

/** At most this many named slices / layers; the rest merge into "Other". */
const MAX_SLICES = 6;
/** At most this many bars / tiles; the rest merge into "Other (n)". */
const MAX_ROWS = 12;
const MONTH_DAYS = 30;
/** About 13 weeks. */
const QUARTER_DAYS = 91;
const OTHER_COLOR = -1;
/** Data that starts more than this many days into its window is labelled with its start instead of the window's length. */
const LATE_START_DAYS = 5;

export const LOADING_QUOTES = 'Loading quotes...';
export const NO_QUOTES = 'No quotes to show yet.';
export const LOADING_HISTORY = 'Loading price history...';
export const NO_HISTORY = 'No price history available.';
export const FAILED_HISTORY = 'Could not load price history.';
export const NO_PROFIT = 'No holdings in profit yet.';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const monthName = dateFmt({ month: 'short' });

/** What identifies a holding for colouring: its symbolKey() and its place in the holdings list. */
interface Named {
  key: string;
  order: number;
}

/** What a builder produces: the data, or why there is none. `layers` names the holdings behind the first layers of a stack. */
export type Built = { data: VisualData; layers?: Named[] } | { message: string };

export type QuoteVisualId = 'donut' | 'market' | 'pl' | 'profitPie' | 'map';
export type HistoryVisualId = Exclude<VisualId, QuoteVisualId>;

/** The part of a snapshot the builders read, for one view. */
export interface VisualsContext {
  group: PortfolioGroup;
  /** The view's holdings, in list order. */
  rows: readonly HoldingRow[];
  base: Currency;
  hideAmounts: boolean;
  /** USD -> INR */
  fxRate?: number;
  /** Quotes have not arrived yet (as opposed to having failed). */
  quotesLoading: boolean;
}

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

/** One symbol of the view with all its lots combined, in the base currency. */
export interface Position extends Named {
  label: string;
  market: Market;
  value: number;
  invested: number;
  pl: number;
  /** Today's change in %. */
  dayPercent: number;
}

/** Display names by symbolKey(): the bare symbol, with the market added when two markets hold the same one. */
export function symbolLabels(holdings: readonly Holding[]): Map<string, string> {
  const markets = new Map<string, Set<Market>>();
  const bare = (h: Holding) => symbolKey(h).slice(h.market.length + 1);
  for (const h of holdings) {
    const set = markets.get(bare(h)) ?? new Set<Market>();
    markets.set(bare(h), set.add(h.market));
  }
  return new Map(holdings.map((h) => [symbolKey(h), markets.get(bare(h))!.size > 1 ? `${bare(h)} (${h.market})` : bare(h)]));
}

/** The priced holdings, lots combined. Holdings without a quote or a needed FX rate are left out. */
export function positions(c: VisualsContext): Position[] {
  const labels = symbolLabels(c.rows.map((r) => r.holding));
  const byKey = new Map<string, Position>();
  c.rows.forEach((r, order) => {
    const p = r.pnl;
    if (!p) return;
    const value = convert(p.current, p.currency, c.base, c.fxRate);
    const invested = convert(p.invested, p.currency, c.base, c.fxRate);
    if (value === undefined || invested === undefined || !Number.isFinite(value) || !Number.isFinite(invested) || !(value > 0)) return;
    const key = symbolKey(r.holding);
    const have = byKey.get(key);
    const day = Number.isFinite(p.dayChangePercent) ? p.dayChangePercent : 0;
    if (!have) {
      byKey.set(key, { key, label: labels.get(key)!, market: r.holding.market, order, value, invested, pl: value - invested, dayPercent: day });
      return;
    }
    have.dayPercent = (have.dayPercent * have.value + day * value) / (have.value + value);
    have.value += value;
    have.invested += invested;
    have.pl += value - invested;
  });
  return [...byKey.values()];
}

const sum = <T>(items: readonly T[], f: (t: T) => number): number => items.reduce((a, t) => a + f(t), 0);

function percentOf(part: number, total: number): number {
  return total > 0 ? (part / total) * 100 : 0;
}

/** To the decimal that shareText() shows. */
const roundShare = (share: number): number => Number(share.toFixed(1));

/** To the decimals that formatPercent() shows (never -0). */
const roundPercent = (p: number): number => Math.round(p * 100) / 100 + 0;

/** Shares of 100 with one decimal that still add up to exactly 100: what rounding down leaves goes to the largest remainders. */
export function sharesOfHundred(values: readonly number[]): number[] {
  const total = sum(values, (v) => v);
  if (!(total > 0)) return values.map(() => 0);
  const exact = values.map((v) => (v / total) * 1000);
  const tenths = exact.map(Math.floor);
  const left = 1000 - sum(tenths, (t) => t);
  const byRemainder = exact.map((e, i) => i).sort((a, b) => exact[b] - tenths[b] - (exact[a] - tenths[a]) || a - b);
  for (const i of byRemainder.slice(0, left)) tenths[i]++;
  return tenths.map((t) => t / 10);
}

export function shareText(share: number): string {
  return share > 0 && share < 0.05 ? '<0.1%' : `${share.toFixed(1)}%`;
}

function tone(n: number): 'gain' | 'loss' | undefined {
  const r = Math.round(n * 100) / 100;
  return r > 0 ? 'gain' : r < 0 ? 'loss' : undefined;
}

/** The `max` largest by `size` (largest first) and the rest. */
export function largest<T extends { order: number }>(items: readonly T[], size: (t: T) => number, max: number): { named: T[]; rest: T[] } {
  const sorted = [...items].sort((a, b) => size(b) - size(a) || a.order - b.order);
  return { named: sorted.slice(0, max), rest: sorted.slice(max) };
}

/** Series colours by symbolKey(). */
export type Colors = ReadonlyMap<string, number>;

/**
 * The colours of one card, for the (at most MAX_SLICES) holdings it names. A holding among the view's largest has its
 * colour of `view`, so that it looks the same on every card; any other gets one this card does not use yet, in list order.
 */
export function cardColors(named: readonly Named[], view: Colors): Colors {
  const colors = new Map<string, number>();
  for (const { key } of named) if (view.has(key)) colors.set(key, view.get(key)!);
  const used = new Set(colors.values());
  const free = Array.from({ length: MAX_SLICES }, (_, i) => i).filter((color) => !used.has(color));
  const others = named.filter(({ key }) => !view.has(key)).sort((a, b) => a.order - b.order);
  others.forEach(({ key }, i) => colors.set(key, free[i]));
  return colors;
}

/**
 * The colours of the view's largest holdings by value. They go by where each first appears in the holdings list, not by
 * rank, so a price move that leaves the same holdings on top repaints nothing.
 */
export function viewColors(all: readonly Position[]): Colors {
  return cardColors(largest(all, (p) => p.value, MAX_SLICES).named, new Map());
}

function names(labels: readonly string[]): string {
  const shown = labels.slice(0, 8).join(', ');
  return labels.length > 8 ? `${shown} and ${labels.length - 8} more` : shown;
}

/** Slices of `size`, largest first, with everything past MAX_SLICES merged into "Other". `money` is left out of titles when hidden. */
function slicesOf(items: readonly Position[], size: (p: Position) => number, view: Colors, c: VisualsContext, of: string, money: (n: number) => string): Slice[] {
  const total = sum(items, size);
  const { named, rest } = largest(items, size, MAX_SLICES);
  const colors = cardColors(named, view);
  const slice = (label: string, name: string, amount: number, color: number): Slice => {
    const share = percentOf(amount, total);
    const text = shareText(share);
    return { label, share: roundShare(share), shareText: text, color, title: `${name}: ${text}${of}${c.hideAmounts ? '' : ` · ${money(amount)}`}` };
  };
  const out = named.map((p) => slice(p.label, p.label, size(p), colors.get(p.key)!));
  if (rest.length > 0) out.push(slice('Other', `Other (${names(rest.map((p) => p.label))})`, sum(rest, size), OTHER_COLOR));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Quote-based visuals
// ---------------------------------------------------------------------------------------------

type QuoteBuilder = (c: VisualsContext, all: readonly Position[]) => Built;

function donut(c: VisualsContext, all: readonly Position[]): Built {
  const n = all.length;
  const count = `${n} ${n === 1 ? 'holding' : 'holdings'}`;
  const slices = slicesOf(all, (p) => p.value, viewColors(all), c, '', (v) => formatMoney(v, c.base));
  const center: [string, string] = c.hideAmounts ? [String(n), n === 1 ? 'holding' : 'holdings'] : [formatMoney(sum(all, (p) => p.value), c.base), count];
  return { data: { kind: 'pie', hole: true, slices, center, notes: [] } };
}

/** Fixed colours, so a market keeps its colour whatever its size. */
const MARKET_COLORS: ReadonlyArray<[Market, number]> = [['US', 0], ['NSE', 1], ['BSE', 2]];

function market(c: VisualsContext, all: readonly Position[]): Built {
  if (c.group === 'crypto') {
    return { data: { kind: 'pie', hole: false, slices: slicesOf(all, (p) => p.value, viewColors(all), c, '', (v) => formatMoney(v, c.base)), notes: [] } };
  }
  const total = sum(all, (p) => p.value);
  const slices: Slice[] = [];
  for (const [m, color] of MARKET_COLORS) {
    const inMarket = all.filter((p) => p.market === m);
    if (inMarket.length === 0) continue;
    const value = sum(inMarket, (p) => p.value);
    const share = percentOf(value, total);
    const text = shareText(share);
    slices.push({ label: m, share: roundShare(share), shareText: text, color, title: `${m}: ${text}${c.hideAmounts ? '' : ` · ${formatMoney(value, c.base)}`}` });
  }
  return { data: { kind: 'pie', hole: false, slices, notes: [] } };
}

function pl(c: VisualsContext, all: readonly Position[]): Built {
  const { named, rest } = largest(all, (p) => p.value, MAX_ROWS);
  const row = (label: string, money: number, percent: number) => ({
    label,
    value: c.hideAmounts ? roundPercent(percent) : money,
    text: c.hideAmounts ? formatPercent(percent) : formatSignedMoney(money, c.base),
    tone: tone(c.hideAmounts ? percent : money) ?? ('neutral' as const),
    title: c.hideAmounts ? `${label}: ${formatPercent(percent)}` : `${label}: ${formatSignedMoney(money, c.base)} (${formatPercent(percent)})`,
  });
  const rows = named.map((p) => row(p.label, p.pl, percentOf(p.pl, p.invested))).sort((a, b) => b.value - a.value);
  if (rest.length > 0) {
    const money = sum(rest, (p) => p.pl);
    rows.push(row(`Other (${rest.length})`, money, percentOf(money, sum(rest, (p) => p.invested))));
  }
  return { data: { kind: 'bars', rows } };
}

function profitPie(c: VisualsContext, all: readonly Position[]): Built {
  const winners = all.filter((p) => tone(p.pl) === 'gain');
  if (winners.length === 0) return { message: NO_PROFIT };
  const losses = sum(all.filter((p) => tone(p.pl) === 'loss'), (p) => p.pl);
  const notes = c.hideAmounts
    ? losses < 0
      ? ['Holdings at a loss are not in the pie.']
      : []
    : [`Gains ${formatSignedMoney(sum(winners, (p) => p.pl), c.base)}`, ...(losses < 0 ? [`Losses not in the pie: ${formatSignedMoney(losses, c.base)}`] : [])];
  return { data: { kind: 'pie', hole: false, slices: slicesOf(winners, (p) => p.pl, viewColors(all), c, ' of gains', (v) => formatSignedMoney(v, c.base)), notes } };
}

function map(c: VisualsContext, all: readonly Position[]): Built {
  const total = sum(all, (p) => p.value);
  const { named, rest } = largest(all, (p) => p.value, MAX_ROWS);
  const tile = (label: string, value: number, change: number) => {
    const share = percentOf(value, total);
    const text = formatPercent(change);
    const money = c.hideAmounts ? '' : ` · ${formatMoney(value, c.base)}`;
    return { label, share: roundShare(share), text, change: roundPercent(change), title: `${label}: ${shareText(share)} of value, ${text} today${money}` };
  };
  const tiles = named.map((p) => tile(p.label, p.value, p.dayPercent));
  if (rest.length > 0) {
    const value = sum(rest, (p) => p.value);
    tiles.push(tile(`Other (${rest.length})`, value, sum(rest, (p) => p.dayPercent * p.value) / value));
  }
  return { data: { kind: 'map', tiles } };
}

/** The last two key figures; they come from the quotes, so they are recomputed on every snapshot. */
function quoteStats(all: readonly Position[]): Stat[] {
  if (all.length === 0) {
    return [
      { label: 'Largest holding', value: '--', note: '' },
      { label: 'In profit', value: '--', note: '' },
    ];
  }
  const top = all.reduce((a, b) => (b.value > a.value ? b : a));
  return [
    { label: 'Largest holding', value: shareText(percentOf(top.value, sum(all, (p) => p.value))), note: top.label },
    { label: 'In profit', value: `${all.filter((p) => tone(p.pl) === 'gain').length} of ${all.length}`, note: all.length === 1 ? 'holding' : 'holdings' },
  ];
}

/** A plain object (not a switch) so tests can watch which builders run. */
export const QUOTE_BUILDERS: Record<QuoteVisualId, QuoteBuilder> = { donut, market, pl, profitPie, map };

// ---------------------------------------------------------------------------------------------
// History-based visuals
// ---------------------------------------------------------------------------------------------

export interface SymbolCloses {
  closes: readonly DailyClose[];
  /** The span these closes were loaded with (a failed reload can leave a shorter series behind). */
  span: HistorySpan;
}

export interface HistoryInput {
  /** By symbolKey(). */
  closes: ReadonlyMap<string, SymbolCloses>;
  /** USD -> INR at load time. */
  usdInr?: number;
  errors: readonly string[];
  /** When the closes were loaded (epoch ms). Undefined = the closes are used as they are, however far back they reach. */
  loadedAt?: number;
}

export interface HistoryModelOptions {
  group: PortfolioGroup;
  holdings: readonly Holding[];
  base: Currency;
  hideAmounts: boolean;
  /** Used only when the load brought no rate. */
  fxRate?: number;
  history: HistoryInput;
}

/** The history-based models of one load, each computed at most once and only when asked for. */
export class HistoryModels {
  private readonly built = new Map<HistoryVisualId, Built>();
  private monthLotList?: DailyLot[];
  private monthPoints?: DayPoint[];
  private quarterPoints?: DayPoint[];
  readonly labels: Map<string, string>;

  constructor(readonly opts: HistoryModelOptions) {
    this.labels = symbolLabels(opts.holdings);
  }

  get(id: HistoryVisualId): Built {
    let b = this.built.get(id);
    if (!b) {
      b = HISTORY_BUILDERS[id](this);
      this.built.set(id, b);
    }
    return b;
  }

  /** The lots that have closes (of the span wanted) and can be converted to the base currency. */
  lots(span?: HistorySpan): DailyLot[] {
    const { holdings, history, base, fxRate } = this.opts;
    return holdings.flatMap((holding): DailyLot[] => {
      const series = history.closes.get(symbolKey(holding));
      const fx = convert(1, nativeCurrency(holding.market), base, history.usdInr ?? fxRate);
      if (!series || series.closes.length === 0 || fx === undefined || (span === '3mo' && series.span !== '3mo')) return [];
      return [{ holding, closes: series.closes, fx }];
    });
  }

  /**
   * The closes the month visuals are made of. A three-month series is cut to what a one-month one holds (and that one
   * to what it is sure to hold), so the figures do not depend on which other visuals are on the board: with a longer
   * series there would often be a day more, because the first day needs a close before it.
   */
  monthCloses(holding: Holding): readonly DailyClose[] {
    const { closes, loadedAt } = this.opts.history;
    const all = closes.get(symbolKey(holding))?.closes ?? [];
    if (loadedAt === undefined) return all;
    const start = monthSpanStart(holding.market, loadedAt);
    return all.filter((c) => c.date >= start);
  }

  /** The lots behind `month`, in the order of its points' values. */
  get monthLots(): DailyLot[] {
    return (this.monthLotList ??= this.lots()
      .map((lot) => ({ ...lot, closes: this.monthCloses(lot.holding) }))
      .filter((lot) => lot.closes.length > 0));
  }

  get month(): DayPoint[] {
    return (this.monthPoints ??= dailyPoints(this.monthLots, { days: MONTH_DAYS }));
  }

  get quarter(): DayPoint[] {
    return (this.quarterPoints ??= dailyPoints(this.lots('3mo'), { days: QUARTER_DAYS }));
  }

  /** Why there is nothing to draw. */
  get emptyMessage(): string {
    return this.opts.history.errors.length > 0 ? FAILED_HISTORY : NO_HISTORY;
  }
}

/** Points that have a day change. */
type ChangePoint = DayPoint & { change: number; percent: number };

const changes = (points: readonly DayPoint[]): ChangePoint[] => points.filter((p): p is ChangePoint => p.change !== undefined);

function moneyAxis(base: Currency): ValueAxis {
  return { kind: 'money', symbol: currencySymbol(base), locale: currencyLocale(base) };
}

/** "since 17 Dec" when the data starts clearly later than the month ending at `last` does; undefined when it covers it. */
function lateStart(first: string, last: string): string | undefined {
  return first > addDays(last, LATE_START_DAYS - (MONTH_DAYS - 1)) ? `since ${shortDate(first)}` : undefined;
}

/** The first four key figures. Always four, "--" when there is no history to take them from. */
function historyStats(h: HistoryModels): Built {
  const days = changes(h.month);
  if (days.length === 0) {
    return { data: { kind: 'stats', stats: ['Best day', 'Worst day', 'Days up', 'Deepest dip'].map((label) => ({ label, value: '--', note: '' })) } };
  }
  const best = days.reduce((a, b) => (b.percent > a.percent ? b : a));
  const worst = days.reduce((a, b) => (b.percent < a.percent ? b : a));
  const period = lateStart(h.month[0].date, h.month[h.month.length - 1].date) ?? `last ${MONTH_DAYS} days`;
  const dip = deepestDip(days.map((d) => d.percent));
  const day = (label: string, p: ChangePoint): Stat => ({ label, value: formatPercent(p.percent), note: shortDate(p.date), tone: tone(p.percent) });
  return {
    data: {
      kind: 'stats',
      stats: [
        day('Best day', best),
        day('Worst day', worst),
        { label: 'Days up', value: `${days.filter((d) => tone(d.percent) === 'gain').length} of ${days.length}`, note: period },
        { label: 'Deepest dip', value: formatPercent(dip), note: 'from peak', tone: tone(dip) },
      ],
    },
  };
}

function daily(h: HistoryModels): Built {
  const days = changes(h.month);
  if (days.length === 0) return { message: h.emptyMessage };
  const { base, hideAmounts } = h.opts;
  const columns: Column[] = days.map((d) => {
    const percent = formatPercent(d.percent);
    const money = hideAmounts ? '' : formatSignedMoney(d.change, base);
    return {
      label: shortDate(d.date),
      value: hideAmounts ? roundPercent(d.percent) : d.change,
      text: hideAmounts ? percent : money,
      title: hideAmounts ? `${longDate(d.date)}: ${percent}` : `${longDate(d.date)}: ${money} (${percent})`,
    };
  });
  return { data: { kind: 'columns', columns, axis: hideAmounts ? { kind: 'percent' } : moneyAxis(base), labelAll: false } };
}

interface Layer extends Named {
  label: string;
  values: number[];
}

function mix(h: HistoryModels): Built {
  const points = h.month;
  if (points.length === 0) return { message: h.emptyMessage };
  const { base, hideAmounts, holdings } = h.opts;
  const bySymbol = new Map<string, Layer>();
  h.monthLots.forEach((lot, i) => {
    const key = symbolKey(lot.holding);
    let layer = bySymbol.get(key);
    if (!layer) {
      const order = holdings.findIndex((x) => symbolKey(x) === key);
      bySymbol.set(key, (layer = { key, label: h.labels.get(key)!, order, values: points.map(() => 0) }));
    }
    points.forEach((p, d) => (layer!.values[d] += p.values[i]));
  });
  const last = points.length - 1;
  const present = [...bySymbol.values()].filter((l) => l.values.some((v) => v > 0));
  const { named, rest } = largest(present, (l) => l.values[last], MAX_SLICES);
  const lastDate = shortDate(points[last].date);
  const layer = (label: string, values: number[], color: number) => {
    const money = hideAmounts ? '' : ` · ${formatMoney(values[last], base)}`;
    return {
      label,
      color,
      values,
      title: `${label}: ${shareText(percentOf(values[last], points[last].total))} of value on ${lastDate}${money}`,
    };
  };
  const colors = cardColors(named, new Map());
  const layers = named.map((l) => layer(l.label, l.values, colors.get(l.key)!));
  if (rest.length > 0) layers.push(layer('Other', points.map((_, d) => sum(rest, (l) => l.values[d])), OTHER_COLOR));
  if (hideAmounts) {
    const shares = points.map((_, d) => sharesOfHundred(layers.map((l) => l.values[d])));
    layers.forEach((l, i) => (l.values = shares.map((day) => day[i])));
  }
  return {
    layers: named.map(({ key, order }) => ({ key, order })),
    data: {
      kind: 'stack',
      labels: points.map((p) => shortDate(p.date)),
      titles: points.map((p) => longDate(p.date)),
      layers,
      axis: hideAmounts ? { kind: 'percent' } : moneyAxis(base),
    },
  };
}

/** Monday to Friday, or all seven days when the data has weekends (crypto). */
function weekRows(h: HistoryModels, days: readonly DayPoint[]): string[] {
  return h.opts.group === 'crypto' || days.some((d) => weekdayIndex(d.date) > 4) ? WEEKDAYS : WEEKDAYS.slice(0, 5);
}

const SCALE_STEPS = [0.5, 1, 2, 3, 5, 10, 20];

/** A round symmetric colour limit covering about 90% of the days. */
export function scaleLimit(values: readonly number[]): number {
  const sorted = values.map(Math.abs).sort((a, b) => a - b);
  const p90 = sorted[Math.max(0, Math.ceil(sorted.length * 0.9) - 1)] ?? 0;
  // The tolerance keeps a computed 10.000000000000009% on the 10% scale.
  return SCALE_STEPS.find((s) => s >= p90 - 1e-9) ?? SCALE_STEPS[SCALE_STEPS.length - 1];
}

function calendar(h: HistoryModels): Built {
  const days = changes(h.quarter);
  if (days.length === 0) return { message: h.emptyMessage };
  const { base, hideAmounts } = h.opts;
  const rows = weekRows(h, days);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const last = days[days.length - 1].date;
  const weeks: CalendarData['weeks'] = [];
  let labelled = '';
  for (let monday = addDays(days[0].date, -weekdayIndex(days[0].date)); monday <= last; monday = addDays(monday, 7)) {
    let month: string | undefined;
    const cells = rows.map((_, i): CalendarDay | null => {
      const d = byDate.get(addDays(monday, i));
      if (!d) return null;
      month ??= monthName(d.date);
      const money = hideAmounts ? '' : ` (${formatSignedMoney(d.change, base)})`;
      return { value: roundPercent(d.percent), title: `${longDate(d.date)}: ${formatPercent(d.percent)}${money}` };
    });
    const week: CalendarData['weeks'][number] = { days: cells };
    if (month && month !== labelled) week.month = labelled = month;
    weeks.push(week);
  }
  return { data: { kind: 'calendar', rows, weeks, max: scaleLimit(days.map((d) => d.percent)) } };
}

function weekday(h: HistoryModels): Built {
  const days = changes(h.quarter);
  if (days.length === 0) return { message: h.emptyMessage };
  const columns: Column[] = weekRows(h, days).map((label, i) => {
    const on = days.filter((d) => weekdayIndex(d.date) === i);
    if (on.length === 0) return { label, value: 0, text: '--', title: `No ${WEEKDAY_NAMES[i]}s in this period` };
    const mean = sum(on, (d) => d.percent) / on.length;
    const count = `${on.length} ${on.length === 1 ? 'day' : 'days'}`;
    return { label, value: roundPercent(mean), text: formatPercent(mean), title: `${WEEKDAY_NAMES[i]}s: ${formatPercent(mean)} on average over ${count}` };
  });
  return { data: { kind: 'columns', columns, axis: { kind: 'percent' }, labelAll: true } };
}

/** A price line per holding row. Prices are only ever sent normalised, and titles give the change in percent. */
function spark(h: HistoryModels): Built {
  const { holdings } = h.opts;
  const series = holdings.map((x) => h.monthCloses(x));
  const today = series.reduce((max, c) => (c.length > 0 && c[c.length - 1].date > max ? c[c.length - 1].date : max), '');
  if (!today) return { message: h.emptyMessage };
  const start = addDays(today, -(MONTH_DAYS - 1));
  const rows: Record<string, SparkRow> = {};
  holdings.forEach((holding, i) => {
    const inWindow = series[i].filter((c) => c.date >= start);
    const closes = inWindow.map((c) => c.close);
    if (closes.length < 2) return;
    const low = Math.min(...closes);
    const range = Math.max(...closes) - low;
    const first = closes[0];
    const last = closes[closes.length - 1];
    rows[holding.id] = {
      points: closes.map((c) => (range > 0 ? Math.round(((c - low) / range) * 100) / 100 : 0.5)),
      up: last >= first,
      title: `${h.labels.get(symbolKey(holding))!}: ${formatPercent(percentOf(last - first, first))} ${lateStart(inWindow[0].date, today) ?? `over ${MONTH_DAYS} days`}`,
    };
  });
  return Object.keys(rows).length > 0 ? { data: { kind: 'spark', rows } } : { message: h.emptyMessage };
}

export const HISTORY_BUILDERS: Record<HistoryVisualId, (h: HistoryModels) => Built> = { stats: historyStats, daily, mix, calendar, weekday, spark };

// ---------------------------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------------------------

function item(id: VisualId, built: Built): VisualItem {
  return 'data' in built ? { id, status: 'ready', data: built.data } : { id, status: 'message', message: built.message };
}

/** A stack with its layers in the view's colours. Those follow the quotes, so this is not part of the memoised model. */
function paint(built: Built, view: Colors): Built {
  if (!('data' in built) || built.data.kind !== 'stack' || !built.layers) return built;
  const named = built.layers;
  const colors = cardColors(named, view);
  return { data: { ...built.data, layers: built.data.layers.map((l, i) => (i < named.length ? { ...l, color: colors.get(named[i].key)! } : l)) } };
}

const isQuoteVisual = (id: VisualId): id is QuoteVisualId => id in QUOTE_BUILDERS;

/**
 * The items for `ids`, in that order. `history` holds the models of the data in hand, undefined while it is loading;
 * `quarter` says whether that data reaches back far enough for the three-month visuals.
 */
export function buildVisualItems(ids: readonly VisualId[], c: VisualsContext, history: HistoryModels | undefined, quarter: boolean): VisualItem[] {
  let all: Position[] | undefined;
  const combined = () => (all ??= positions(c));
  return ids.map((id): VisualItem => {
    if (isQuoteVisual(id)) {
      if (combined().length === 0) {
        return c.quotesLoading ? { id, status: 'loading', message: LOADING_QUOTES } : { id, status: 'message', message: NO_QUOTES };
      }
      return item(id, QUOTE_BUILDERS[id](c, combined()));
    }
    const needs = VISUALS.find((d) => d.id === id)!.needs;
    if (!history || (needs === 'quarter' && !quarter)) return { id, status: 'loading', message: LOADING_HISTORY };
    const built = id === 'mix' ? paint(history.get(id), viewColors(combined())) : history.get(id);
    if (id !== 'stats' || !('data' in built) || built.data.kind !== 'stats') return item(id, built);
    return item(id, { data: { kind: 'stats', stats: [...built.data.stats, ...quoteStats(combined())] } });
  });
}
