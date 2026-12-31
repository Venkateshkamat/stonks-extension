import { AccountRef } from '../accounts';
import { parseAmount } from '../values';
import { FileBuilder } from './builder';
import { isBondText, isCusip, isFundText, isMoneyMarketFund, isOption, isTotal, usSymbol } from './instruments';

/** Coins some US brokers list among the stocks. Their tickers are also those of funds (BTC, ETH), at a very different price. */
const COINS = /^(?:bitcoin|ethereum|ether|litecoin|solana|dogecoin)$/i;

export interface UsRow {
  account?: AccountRef;
  symbol: string;
  description: string;
  /** The kind of security, for files that say it: "Equity", "Option", "Fixed Income". */
  type?: string;
  /** The cells as they are in the file. */
  quantity: string;
  unitPrice?: string;
  totalCost?: string | number;
  buyDate?: string;
}

/** Adds one row of a US broker's list of positions, or lists it as skipped with the reason. */
export function addUsRow(file: FileBuilder, row: UsRow): void {
  const { account, description, type = '' } = row;
  // Longer than any symbol, and a long run of asterisks takes seconds to match.
  const written = row.symbol.slice(0, 65);
  const cell = written.replace(/\*+$/, '').trim();
  // A row with shares and nothing that names them is listed below: it must not vanish.
  if (cell === '' && description === '' && row.quantity === '') return;
  const quantity = parseAmount(row.quantity);
  if (quantity === undefined && isTotal(cell || description)) return;

  if (isCash(row, cell, quantity)) return file.skip(cell || description, 'cash', account);
  if (quantity === 0) return;
  const symbol = usSymbol(cell);
  const readable = description || cell;
  if (/^options?$/i.test(type) || isOption(cell) || (!symbol && isOption(description))) return file.skip(readable, 'option', account);
  if (/^(?:fixed income|bonds?|cds?)\b/i.test(type)) return file.skip(readable, 'bond', account);
  if (!symbol) {
    const reason = isBondText(readable) ? 'bond' : isFundText(readable) ? 'fund' : isCusip(cell) ? 'bond' : 'unreadable';
    return file.skip(readable, reason, account);
  }
  file.add({
    account,
    symbol,
    name: description,
    market: COINS.test(description) ? 'CRYPTO' : 'US',
    quantity,
    unitPrice: parseAmount(row.unitPrice ?? ''),
    totalCost: typeof row.totalCost === 'string' ? parseAmount(row.totalCost) : row.totalCost,
    buyDate: row.buyDate,
  });
}

function isCash(row: UsRow, symbol: string, quantity: number | undefined): boolean {
  if (row.symbol.slice(0, 65).endsWith('**') || isMoneyMarketFund(symbol) || /^cash and money/i.test(row.type ?? '')) return true;
  // CASH is also the ticker of a bank, but only a position in it has a number of shares.
  if (/^(?:cash\b|pending activity)/i.test(symbol)) return quantity === undefined || symbol.length > 4;
  return usSymbol(symbol) === undefined && /^(?:cash\b|us dollar)|\bdeposit (?:program|sweep|account)|\bmoney (?:market|fund|account)|\bsweep\b/i.test(row.description);
}
