import { Sheet } from '../types';
import { normalizeHeader, parseAmount } from '../values';

/** Brokers put titles, summaries and names above the table, but never this many lines. */
export const HEADER_ROWS = 40;
/** More columns than any export has. */
const MAX_COLUMNS = 200;

/** The columns of a table by title, so that their order and extra ones do not matter. */
export class Columns {
  private readonly index = new Map<string, number>();
  /** How many columns there are, up to the last one with a title. */
  readonly width: number;

  constructor(header: readonly string[]) {
    let width = header.length;
    while (width > 0 && header[width - 1] === '') width--;
    this.width = width;
    const titles = header.slice(0, MAX_COLUMNS).map((cell) => normalizeHeader(cell.slice(0, 200)));
    titles.forEach((title, i) => this.add(title, i));
    // Schwab writes some titles twice, "Qty (Quantity)", and others end in a unit, "Price ($)": both parts are names too.
    titles.forEach((title, i) => {
      const parts = /^([^(]+) \(([^()]+)\)$/.exec(title);
      if (parts) for (const part of parts.slice(1)) this.add(part, i);
    });
  }

  /** The column with the first of these titles (as normalizeHeader gives them) that is there. */
  find(...titles: string[]): number | undefined {
    for (const title of titles) {
      const i = this.index.get(title);
      if (i !== undefined) return i;
    }
    return undefined;
  }

  match(pattern: RegExp): number | undefined {
    for (const [title, i] of this.index) if (pattern.test(title)) return i;
    return undefined;
  }

  has(...titles: string[]): boolean {
    return titles.every((title) => this.index.has(title));
  }

  hasAny(...titles: string[]): boolean {
    return titles.some((title) => this.index.has(title));
  }

  private add(title: string, i: number): void {
    if (title !== '' && !this.index.has(title)) this.index.set(title, i);
  }
}

export interface Table {
  columns: Columns;
  /** All rows of the sheet; the ones of the table start after `headerRow`. */
  rows: string[][];
  headerRow: number;
}

/** The table whose header passes `isHeader`, in the first sheet that has one. */
export function findTable(sheets: readonly Sheet[], isHeader: (columns: Columns) => boolean): Table | undefined {
  for (const { rows } of sheets) {
    const end = Math.min(rows.length, HEADER_ROWS);
    for (let headerRow = 0; headerRow < end; headerRow++) {
      if (rows[headerRow].length < 2) continue;
      const columns = new Columns(rows[headerRow]);
      if (isHeader(columns)) return { columns, rows, headerRow };
    }
  }
  return undefined;
}

/** What brokers call the number of a client, as normalizeHeader gives it, perhaps with the number in the same cell. */
const CLIENT_TITLE = /^(?:client id|unique client code|client code|ucc)(?: ?[:\-\u2013\u2014]+ ?(.*))?$/;
/** Letters and digits in one piece, or digits in short groups ("9900 054 321", "AB-1234"). */
const CLIENT_NUMBER = /^(?:[a-z*]{0,10}\d+|(?:[a-z]{1,2}[ -]?)?\d{1,6}(?:[ -]\d{1,6}){0,4})$/;
/** "15-01-2026" is in groups of digits too. */
const GROUPED_DATE = /^\d{1,4}[ -]\d{1,2}[ -]\d{1,4}$/;

/**
 * The client ID in the lines above the table: after its title in the same cell, or in the next cell that is not empty.
 * Without it, two accounts of a broker could not be told apart. Only its last digits are ever kept.
 */
export function clientNumber({ rows, headerRow }: Table): string | undefined {
  for (const row of rows.slice(0, headerRow)) {
    for (let i = 0; i < row.length; i++) {
      const title = CLIENT_TITLE.exec(normalizeHeader(row[i].slice(0, 200)));
      if (!title) continue;
      // No copy of the rest of the row. A title is filled itself, so no stretch of empty cells is walked twice.
      let next = i + 1;
      while (row[next] === '') next++;
      const value = title[1] || normalizeHeader((row[next] ?? '').slice(0, 200));
      if (CLIENT_NUMBER.test(value) && !GROUPED_DATE.test(value) && /(?:\d\D*){3}/.test(value)) return value;
    }
  }
  return undefined;
}

/**
 * The rows under the header, without disclaimers and section titles, which fill a single cell, and without the header
 * where it is repeated. `quantity` is the column that is made unreadable in a shifted row.
 */
export function* dataRows(table: Table, quantity: number | undefined): Generator<string[]> {
  const header = table.rows[table.headerRow];
  const rows = table.rows.slice(table.headerRow + 1).filter((row) => !isSingleCell(row) && !isRepeatedHeader(row, header));
  const numbersLast = endsInNumbers(rows, table.columns.width);
  for (const row of rows) yield withoutShift(row, table.columns.width, quantity, numbersLast);
}

/** The titles again, as above the next account or page. */
export function isRepeatedHeader(row: readonly string[], header: readonly string[]): boolean {
  return !isSingleCell(row) && row.every((cell, i) => cell === '' || normalizeHeader(cell.slice(0, 200)) === normalizeHeader((header[i] ?? '').slice(0, 200)));
}

/** Whether the last titled column holds numbers, going by the rows that fit under the titles. */
export function endsInNumbers(rows: readonly string[][], width: number): boolean {
  let numbers = 0;
  let words = 0;
  for (const row of rows) {
    const last = row[width - 1];
    if (!last || row.slice(width).some((cell) => cell !== '')) continue;
    if (looksNumeric(last)) numbers++;
    else words++;
  }
  return numbers > words;
}

/** A number, a piece of one that a comma has split off ("($24", "690.00)"), or a sign that there is none. */
const looksNumeric = (cell: string): boolean => /^[^a-z\d]*\d[^a-z]*$/i.test(cell) || parseAmount(cell) !== undefined || /^(?:-+|n\/a)$/i.test(cell);

/**
 * A row that goes on beyond the last title may have an amount with commas but no quotes in it: $1,234.50 became two
 * cells, and the price would be read as 1. Its numbers cannot be trusted, so its quantity is replaced with something
 * that is not a number, and the row is reported as unreadable under its own symbol and account. Words in an untitled
 * column are a note, but only after a column of numbers: after a column of words, a shift pushes a word out.
 */
export function withoutShift(row: string[], width: number, quantity: number | undefined, numbersLast = false): string[] {
  if (quantity === undefined || !row[quantity]) return row;
  const beyond = row.slice(width).filter((cell) => cell !== '');
  if (beyond.length === 0 || (numbersLast && !beyond.some(looksNumeric))) return row;
  return row.map((cell, j) => (j === quantity ? '?' : cell));
}

export function isSingleCell(row: readonly string[]): boolean {
  let filled = 0;
  for (const cell of row) if (cell !== '' && ++filled > 1) return false;
  return true;
}

/** The text of a cell; '' for a column that is not there and for the signs brokers use for "nothing". */
export function cellAt(row: readonly string[], column: number | undefined): string {
  const cell = column === undefined ? '' : (row[column] ?? '');
  return /^(?:-+|\u2013|\u2014|n\/a)$/i.test(cell) ? '' : cell;
}
