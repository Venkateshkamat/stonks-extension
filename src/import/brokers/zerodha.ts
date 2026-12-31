import { Sheet } from '../types';
import { normalizeHeader, parseAmount } from '../values';
import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { addIndianRow } from './india';
import { cellAt, clientNumber, Columns, dataRows, findTable, Table } from './table';

const isConsole = (c: Columns): boolean => c.has('symbol', 'isin', 'quantity available', 'average price');

/** The CSV from Kite's holdings page, and the workbook from Console. Both are the same account, so they share a name. */
export const zerodha: BrokerFormat = {
  broker: 'Zerodha',
  guide: { fileType: 'CSV or Excel', where: "In Console, open Portfolio, then Holdings, and click XLSX next to Download. The CSV from Kite's Holdings page works too." },
  read(sheets) {
    const file = new FileBuilder('Zerodha');
    const kite = findTable(sheets, (c) => c.has('instrument', 'qty') && c.hasAny('avg. cost', 'avg cost') && ['cur. val', 'net chg', 'day chg'].filter((title) => c.has(title)).length >= 2);
    if (kite) addKite(file, kite);
    else if (!addConsole(file, sheets)) return undefined;
    return { kind: 'parsed', file: file.build() };
  },
};

function addKite(file: FileBuilder, table: Table): void {
  const c = table.columns;
  const [symbol, quantity, price, total] = [c.find('instrument'), c.find('qty'), c.find('avg. cost', 'avg cost'), c.find('invested')];
  for (const row of dataRows(table, quantity)) {
    addIndianRow(file, { symbol: cellAt(row, symbol), quantity: cellAt(row, quantity), unitPrice: cellAt(row, price), totalCost: cellAt(row, total) });
  }
}

/** The workbook lists everything twice: in "Combined", and in "Equity" or "Mutual Funds". */
function addConsole(file: FileBuilder, sheets: Sheet[]): boolean {
  const named = (name: string): Sheet[] => sheets.filter((s) => normalizeHeader(s.name) === name);
  const funds = findTable(named('mutual funds'), isConsole);
  const equity = findTable(named('equity'), isConsole);
  const holdings = equity ?? findTable(named('combined'), isConsole) ?? findTable(sheets.filter((s) => normalizeHeader(s.name) !== 'mutual funds'), isConsole);
  const first = holdings ?? funds;
  if (first) file.account = { number: clientNumber(first) };
  if (holdings) addConsoleTable(file, holdings, false);
  if (funds && (equity || !holdings)) addConsoleTable(file, funds, true);
  return holdings !== undefined || funds !== undefined;
}

function addConsoleTable(file: FileBuilder, table: Table, isFund: boolean): void {
  const c = table.columns;
  const [symbol, isin, type, price] = [c.find('symbol'), c.find('isin'), c.find('instrument type'), c.find('average price')];
  const available = c.find('quantity available');
  // Pledged shares are still owned. "Quantity Long Term" is not added: those are part of the available ones.
  const pledged = [c.find('quantity pledged (margin)'), c.find('quantity pledged (loan)')];
  for (const row of dataRows(table, available)) {
    // As the file has it: "N/A" and "--" are not the same as nothing here, or only the pledged shares would be counted.
    const own = available === undefined ? '' : (row[available] ?? '');
    const parts = [own, ...pledged.map((column) => cellAt(row, column))].filter((cell) => cell !== '').map((cell) => parseAmount(cell));
    addIndianRow(file, {
      symbol: cellAt(row, symbol),
      isin: cellAt(row, isin),
      isFund: isFund || /mutual fund/i.test(cellAt(row, type)),
      quantity: parts.length === 0 ? undefined : parts.includes(undefined) ? '?' : (parts as number[]).reduce((sum, n) => sum + n, 0),
      unitPrice: cellAt(row, price),
    });
  }
}
