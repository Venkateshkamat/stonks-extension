import { Market } from '../types';

/** One table of an imported file: a CSV has one, a workbook one per sheet. Cells are trimmed text; an empty cell is ''. */
export interface Sheet {
  name: string;
  rows: string[][];
}

/** A holding read from a file, before its symbol has been checked. */
export interface ParsedHolding {
  /** The symbol as the file writes it (tidied up), or '' when the file only has an ISIN. */
  symbol: string;
  isin?: string;
  /** Company or fund name from the file: shown in the review only, never stored or sent anywhere. */
  name?: string;
  /** The market to look the symbol up on. Indian holdings start as NSE and may end up as BSE once checked. */
  market: Market;
  quantity: number;
  /** Purchase price per unit, in the market's own currency. */
  buyPrice: number;
  /** YYYY-MM-DD */
  buyDate?: string;
  /** A label that tells accounts apart, e.g. "ROTH IRA". Never holds a full account number. */
  account?: string;
}

export type SkipReason =
  | 'cash'
  | 'option'
  | 'bond'
  | 'fund'
  | 'short'
  | 'no-price'
  | 'transferred'
  | 'incomplete-history'
  | 'other-market'
  | 'unreadable';

/** A row (or, for a transaction history, a symbol) that is left out, and why. */
export interface SkippedRow {
  label: string;
  reason: SkipReason;
  account?: string;
}

export interface ParsedFile {
  /** Display name, stored with the holdings so that a later import can replace them: "Fidelity". */
  broker: string;
  holdings: ParsedHolding[];
  skipped: SkippedRow[];
  /** Things the user should know before importing, e.g. that quantities were worked out from a history. */
  notes: string[];
}

/** Which column of a sheet holds what (0-based). A price per unit or a total cost is required. */
export interface ColumnMapping {
  sheet: number;
  headerRow: number;
  market: Market;
  broker: string;
  symbol?: number;
  isin?: number;
  quantity?: number;
  price?: number;
  totalCost?: number;
  date?: number;
  account?: number;
}

export type Interpretation =
  | { kind: 'parsed'; file: ParsedFile }
  /** A known file that cannot be imported, e.g. because the broker leaves out the purchase price. */
  | { kind: 'unsupported'; broker: string; message: string }
  /** Not a known broker file: the user matches the columns, starting from this guess. */
  | { kind: 'columns'; guess: ColumnMapping }
  | { kind: 'empty'; message: string };

/** What an import does with the holdings that are already there. */
export type ImportMode = 'replace-broker' | 'replace-all' | 'add';
