import { FORMATS } from './brokers';
import { cellAt, isSingleCell } from './brokers/table';
import { guessColumns, plainTitle, tooManyHoldings } from './columns';
import { ColumnMapping, Interpretation, Sheet } from './types';
import { parseAmount } from './values';

export { SUPPORTED_BROKERS } from './brokers';
export type { SupportedBroker } from './brokers';
export { applyColumns } from './columns';

/**
 * Finds out which broker a file is from and reads it. A file that no broker format recognises, also because a column it
 * needs is missing, comes back as a guess of what the columns hold, for the user to check.
 */
export function interpretSheets(sheets: Sheet[], fileName: string): Interpretation {
  if (sheets.every((sheet) => sheet.rows.every(isSingleCell))) return { kind: 'empty', message: 'There is no table in this file.' };
  for (const format of FORMATS) {
    const reading = format.read(sheets);
    if (!reading) continue;
    if (reading.kind !== 'parsed') return reading;
    const { file } = reading;
    if (file.holdings.length === 0 && file.skipped.length === 0) return { kind: 'empty', message: `This ${file.broker} file has no holdings in it.` };
    const problem = tooManyHoldings(file);
    return problem ? { kind: 'unsupported', broker: file.broker, message: problem } : reading;
  }
  const guess = guessColumns(sheets, fileName);
  if (listsSales(sheets, guess)) {
    return { kind: 'unsupported', broker: guess.broker, message: 'This file lists transactions, not what you hold now. Export your holdings or positions instead.' };
  }
  return { kind: 'columns', guess };
}

/** Titles of columns that say whether a row is a purchase or a sale, as `plainTitle` gives them. */
const ACTION = /^(?:side|order side|trade side|direction|action|activity|activity type|type|order type|transaction|transaction type|type of transaction|trans(?:action)? code|trans type|trade type|txn type|deal type|trade action|txn|b s)$|\bbuy (?:or )?sell\b/;
/** Among those, the ones where a lone S can only mean sell. */
const BUY_OR_SELL = /^(?:side|order side|trade side|direction|trade type|b s)$|\bbuy (?:or )?sell\b/;

/**
 * Titles that only a list of sales has. "Close", "Close price" and "Previous close" are market prices, so of the closing
 * ones only a date or what was received counts. "Sell" alone is often a button.
 */
const SOLD =
  /^(?:(?:sell|sale|sales|sold|exit) (?:date|dt|price|rate|value|amount|amt|proceeds|qty|quantity)|avg (?:sell|sale|selling|exit) price|sell avg price|selling price|sold on|(?:close|closed) (?:date|amount|proceeds)|closing date|date (?:sold|closed)|date of (?:sale|disposition)|(?:disposition|disposal) date|(?:total |net )?proceeds)(?: ist)?$/;

/**
 * A history of trades or orders has the columns of a holdings file, but its sales and its cancelled orders would be
 * imported as if they were holdings, and so would a list of sold shares. "Long" and "Short" in a Side column are holdings.
 */
function listsSales(sheets: Sheet[], { sheet, headerRow }: ColumnMapping): boolean {
  const rows = sheets[sheet]?.rows ?? [];
  const body = rows.slice(headerRow + 1);
  return (rows[headerRow] ?? []).some((cell, column) => {
    const title = plainTitle(cell);
    const some = (pattern: RegExp): boolean => body.some((row) => pattern.test(cellAt(row, column).replace(/_/g, ' ')));
    // An empty column, or one of zeros, is of no sale.
    if (SOLD.test(title)) return body.some((row) => !/^(?:na)?$/i.test(cellAt(row, column)) && parseAmount(cellAt(row, column)) !== 0);
    if (/^(?:order )?status$/.test(title)) return some(/^(?:cancell?ed|rejected|pending|expired|failed)$/i);
    if (!ACTION.test(title)) return false;
    return some(/\b(?:sell|sold|sld|sales?|redemption|redeem|redeemed)\b/i) || (some(/^s$/i) && (BUY_OR_SELL.test(title) || some(/^[bp]$/i)));
  });
}
