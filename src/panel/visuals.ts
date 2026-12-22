/**
 * The catalogue of visuals the panel can show, and the model the extension posts for them. Types only plus the
 * registry: no data is computed here (see visualModels.ts), so the webview contract can be read in one place.
 */
import { HistorySpan } from '../types';

export type { HistorySpan };

export type VisualId = 'donut' | 'market' | 'pl' | 'profitPie' | 'map' | 'stats' | 'daily' | 'mix' | 'calendar' | 'weekday' | 'spark';

/** The data a visual is built from: the live quotes alone, or daily history reaching back a month or a quarter. */
export type VisualNeeds = 'quotes' | 'month' | 'quarter';

export interface VisualDef {
  id: VisualId;
  name: string;
  note: string;
  needs: VisualNeeds;
  /** A card on the board, or part of the holdings table. */
  placement: 'board' | 'table';
}

/** In catalogue order. */
export const VISUALS: readonly VisualDef[] = [
  { id: 'donut', name: 'Allocation donut', note: 'Share of your money in each holding.', needs: 'quotes', placement: 'board' },
  { id: 'market', name: 'Market pie', note: 'Split across NSE, BSE and US. In Crypto it shows your coins.', needs: 'quotes', placement: 'board' },
  { id: 'pl', name: 'Profit and loss bars', note: 'Which holdings made or lost you money.', needs: 'quotes', placement: 'board' },
  { id: 'profitPie', name: 'Profit pie', note: 'Which holdings your gains came from.', needs: 'quotes', placement: 'board' },
  { id: 'map', name: 'Holdings map', note: 'Tile size is value. Colour is the change today.', needs: 'quotes', placement: 'board' },
  { id: 'stats', name: 'Key figures', note: 'Best and worst day, days up, deepest dip.', needs: 'month', placement: 'board' },
  { id: 'daily', name: 'Daily profit columns', note: 'What you gained or lost each day, last 30 days.', needs: 'month', placement: 'board' },
  { id: 'mix', name: 'Mix over time', note: 'What your total was made of each day.', needs: 'month', placement: 'board' },
  { id: 'calendar', name: 'Day by day', note: 'Good and bad days at a glance, three months.', needs: 'quarter', placement: 'board' },
  { id: 'weekday', name: 'Weekday pattern', note: 'Your average change on each day of the week.', needs: 'quarter', placement: 'board' },
  { id: 'spark', name: 'Row sparklines', note: 'A small 30-day line in every holdings row.', needs: 'month', placement: 'table' },
];

/** The layout until the user changes it. */
export const DEFAULT_VISUALS: readonly VisualId[] = ['donut', 'pl', 'stats', 'spark'];

export function isVisualId(v: unknown): v is VisualId {
  return VISUALS.some((d) => d.id === v);
}

/** A layout from untrusted input: unknown ids and duplicates are dropped, order is kept. Undefined if not an array. */
export function sanitizeVisuals(raw: unknown): VisualId[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return [...new Set(raw.filter(isVisualId))];
}

/** The smallest daily history that serves every visual of the layout; undefined when none of them needs any. */
export function historySpanFor(layout: readonly VisualId[]): HistorySpan | undefined {
  let span: HistorySpan | undefined;
  for (const d of VISUALS) {
    if (!layout.includes(d.id)) continue;
    if (d.needs === 'quarter') return '3mo';
    if (d.needs === 'month') span = '1mo';
  }
  return span;
}

/** What the webview's "add visual" list shows. */
export type CatalogueEntry = Pick<VisualDef, 'id' | 'name' | 'note' | 'placement'>;

export const CATALOGUE: readonly CatalogueEntry[] = VISUALS.map(({ id, name, note, placement }) => ({ id, name, note, placement }));

/** PanelModel.visuals. */
export interface VisualsModel {
  catalogue: CatalogueEntry[];
  layout: VisualId[];
  /** In layout order; empty in the Heatmap view and in an empty view. */
  items: VisualItem[];
}

export type VisualItem = { id: VisualId; status: 'ready'; data: VisualData } | { id: VisualId; status: 'loading' | 'message'; message: string };

export interface Slice {
  label: string;
  /** 0-100 */
  share: number;
  /** e.g. "34.7%" */
  shareText: string;
  /** Series colour 0-5, or -1 for "Other". */
  color: number;
  title: string;
}

export interface ValueAxis {
  kind: 'money' | 'percent';
  /** Money axes only. */
  symbol?: string;
  locale?: string;
}

export interface PieData {
  kind: 'pie';
  /** True for a donut. */
  hole: boolean;
  slices: Slice[];
  center?: [string, string];
  notes: string[];
}

export interface BarRow {
  label: string;
  value: number;
  text: string;
  tone: 'gain' | 'loss' | 'neutral';
  title: string;
}

export interface BarsData {
  kind: 'bars';
  /** Best to worst; an "Other (n)" row, if any, comes last. */
  rows: BarRow[];
}

export interface MapTile {
  label: string;
  /** 0-100 of the value */
  share: number;
  text: string;
  /** % change today */
  change: number;
  title: string;
}

export interface MapData {
  kind: 'map';
  tiles: MapTile[];
}

export interface Stat {
  label: string;
  value: string;
  note: string;
  tone?: 'gain' | 'loss';
}

export interface StatsData {
  kind: 'stats';
  /** Exactly 6. */
  stats: Stat[];
}

export interface Column {
  label: string;
  value: number;
  text: string;
  title: string;
}

export interface ColumnsData {
  kind: 'columns';
  columns: Column[];
  axis: ValueAxis;
  /** Every column gets its value written on it (few columns). */
  labelAll: boolean;
}

export interface StackLayer {
  label: string;
  color: number;
  /** One per entry of `labels`. */
  values: number[];
  title: string;
}

export interface StackData {
  kind: 'stack';
  labels: string[];
  titles: string[];
  layers: StackLayer[];
  axis: ValueAxis;
}

export interface CalendarDay {
  /** % change */
  value: number;
  title: string;
}

export interface CalendarData {
  kind: 'calendar';
  /** Mon..Fri, or Mon..Sun. */
  rows: string[];
  /** `days` has one entry per row; null = no trading that day. `month` heads the first week of a month. */
  weeks: Array<{ month?: string; days: Array<CalendarDay | null> }>;
  /** Symmetric colour scale limit, in %. */
  max: number;
}

export interface SparkRow {
  /** 30-day price, normalised to 0..1. */
  points: number[];
  up: boolean;
  title: string;
}

export interface SparkData {
  kind: 'spark';
  /** By holding id. */
  rows: Record<string, SparkRow>;
}

export type VisualData = PieData | BarsData | MapData | StatsData | ColumnsData | StackData | CalendarData | SparkData;
