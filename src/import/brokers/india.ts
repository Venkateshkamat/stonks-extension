import { FileBuilder } from './builder';
import { indianSymbol, isFundText, isIndianBondIsin, isIndianBondSymbol, isTotal, parseIsin } from './instruments';
import { Market } from '../../types';
import { parseAmount } from '../values';

export interface IndianRow {
  symbol?: string;
  isin?: string;
  name?: string;
  market?: Market;
  /** The file says that this is a mutual fund. */
  isFund?: boolean;
  quantity: string | number | undefined;
  unitPrice: string;
  totalCost?: string;
}

/** Adds one row of an Indian broker's list of holdings, or lists it as skipped with the reason. */
export function addIndianRow(file: FileBuilder, row: IndianRow): void {
  const cell = row.symbol ?? '';
  const name = blankNa(row.name);
  const isin = parseIsin(row.isin ?? '');
  // A row with shares and nothing that names them is listed below. Groww fills an empty table with a line of NA and zeros.
  if (blankNa(cell) === '' && name === '' && !isin && blankNa(String(row.quantity ?? '')) === '') return;
  if (isTotal(cell || name)) return;

  const quantity = typeof row.quantity === 'string' ? parseAmount(row.quantity) : row.quantity;
  if (quantity === 0) return;
  const symbol = indianSymbol(cell);
  const label = name || cell;
  // Exchange-traded funds have a fund's ISIN too, but they also have a symbol.
  if (row.isFund || (!symbol && isin?.startsWith('INF') && cell !== '') || (!symbol && !isin && isFundText(label))) return file.skip(label, 'fund');
  if (isIndianBondIsin(isin) || (symbol && isIndianBondSymbol(symbol))) return file.skip(label, 'bond');
  if (!symbol && !isin) return file.skip(label, 'unreadable');
  file.add({
    symbol: symbol ?? '',
    isin,
    name,
    market: row.market ?? 'NSE',
    quantity,
    unitPrice: parseAmount(row.unitPrice),
    totalCost: parseAmount(row.totalCost ?? ''),
    label,
  });
}

function blankNa(cell = ''): string {
  return /^na$/i.test(cell) ? '' : cell;
}
