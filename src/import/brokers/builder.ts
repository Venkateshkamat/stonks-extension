import { Market } from '../../types';
import { MAX_AMOUNT } from '../../validation';
import { AccountRef, accountLabels, safeText } from '../accounts';
import { ParsedFile, ParsedHolding, SkippedRow, SkipReason } from '../types';
import { parseDay } from '../values';

/** More than any private portfolio has, and every symbol has to be looked up. */
export const MAX_HOLDINGS = 500;
/** What the review screen lists at most. A file with more unusable rows is the wrong file. */
const MAX_SKIPPED = 500;

export interface PositionRow {
  account?: AccountRef;
  /** '' when the file only has an ISIN. */
  symbol: string;
  isin?: string;
  name?: string;
  market: Market;
  /** Undefined when the cell cannot be read. */
  quantity: number | undefined;
  /** Purchase price per share. */
  unitPrice?: number;
  /** What the whole position cost. */
  totalCost?: number;
  /** The date cell as the file has it, or a day worked out from a history. */
  buyDate?: string;
  /** The file writes the day before the month. */
  dayFirst?: boolean;
  /** What to call the row when it is left out, if not by its symbol or name. */
  label?: string;
}

interface Position {
  holding: ParsedHolding;
  account: number;
  cost: number;
}

/** Collects the rows of a file into a ParsedFile, with the rules that are the same for every broker. */
export class FileBuilder {
  private readonly accounts: AccountRef[] = [];
  private readonly accountIds = new Map<string, number>();
  private readonly positions: Position[] = [];
  private readonly byKey = new Map<string, Position>();
  private readonly skipped: Array<{ row: SkippedRow; account: number }> = [];
  private readonly withCash = new Set<number>();
  private readonly notes: string[] = [];
  private skippedCount = 0;
  private lostDates = 0;
  /** For a file that names one account above its table: that of every row without its own. */
  account?: AccountRef;

  /** `combine`: rows of one symbol in one account are one holding. Off for files that list single purchases. */
  constructor(
    private readonly broker: string,
    private readonly combine = true,
  ) {}

  /** Adds a holding, or lists the row as skipped when it is not one that can be tracked. An empty position is dropped. */
  add(row: PositionRow): void {
    const { quantity } = row;
    const label = row.label || row.symbol || row.name || row.isin || '';
    if (quantity === 0) return;
    if (quantity === undefined || Math.abs(quantity) > MAX_AMOUNT) return this.skip(label, 'unreadable', row.account);
    if (quantity < 0) return this.skip(label, 'short', row.account);
    const price = pricePerShare(quantity, row.unitPrice, row.totalCost);
    if (price === 'contradiction') return this.skip(label, 'unreadable', row.account);
    if (price === undefined) return this.skip(label, 'no-price', row.account);

    const buyDate = buyDay(row.buyDate ?? '', row.dayFirst);
    // A holding is fine without its date, but the user should know that the file had one.
    if (row.buyDate && !buyDate) this.lostDates++;

    const account = this.accountId(row.account);
    const key = [account, row.market, row.symbol, row.isin ?? ''].join('|');
    const same = this.combine ? this.byKey.get(key) : undefined;
    if (same) {
      const h = same.holding;
      same.cost += price * quantity;
      h.quantity = round(h.quantity + quantity, 12);
      h.buyPrice = round(same.cost / h.quantity, 10);
      // The oldest date, but only if it is known for all: otherwise some of the shares may be older still.
      if (h.buyDate && buyDate) h.buyDate = h.buyDate < buyDate ? h.buyDate : buyDate;
      else delete h.buyDate;
      return;
    }
    const holding: ParsedHolding = { symbol: row.symbol, market: row.market, quantity: round(quantity, 12), buyPrice: round(price, 10) };
    if (row.isin) holding.isin = row.isin;
    if (row.name) holding.name = safeText(row.name);
    if (buyDate) holding.buyDate = buyDate;
    const position = { holding, account, cost: price * quantity };
    this.positions.push(position);
    if (this.combine) this.byKey.set(key, position);
  }

  skip(label: string, reason: SkipReason, ref?: AccountRef): void {
    const account = this.accountId(ref);
    // Cash is not a holding, so one line per account is enough to say that it is left out.
    if (reason === 'cash') {
      if (this.withCash.has(account)) return;
      this.withCash.add(account);
    }
    this.skippedCount++;
    if (this.skipped.length < MAX_SKIPPED) this.skipped.push({ row: { label: safeText(label) || 'Row without a name', reason }, account });
  }

  /** Each note is shown once, however often there is a reason for it. */
  note(text: string): void {
    if (!this.notes.includes(text)) this.notes.push(text);
  }

  build(): ParsedFile {
    const labels = accountLabels(this.accounts);
    const withAccount = <T extends { account?: string }>(item: T, account: number): T => {
      const label = labels[account];
      return label ? { ...item, account: label } : item;
    };
    const notes = [...this.notes];
    if (this.lostDates === 1) notes.push('1 purchase date could not be used, so that holding is imported without one.');
    else if (this.lostDates > 1) notes.push(`${this.lostDates.toLocaleString('en-US')} purchase dates could not be used, so these holdings are imported without one.`);
    const more = this.skippedCount - this.skipped.length;
    if (more > 0) notes.push(`${more.toLocaleString('en-US')} more rows were left out and are not listed.`);
    return {
      broker: this.broker,
      holdings: this.positions.map((p) => withAccount(p.holding, p.account)),
      skipped: this.skipped.map((s) => withAccount(s.row, s.account)),
      notes,
    };
  }

  /** Accounts are kept apart by number and name, never by their label: two can end up with the same one. */
  private accountId(ref: AccountRef = this.account ?? {}): number {
    const key = JSON.stringify([ref.number ?? '', ref.name ?? '']);
    let id = this.accountIds.get(key);
    if (id === undefined) {
      id = this.accounts.push(ref) - 1;
      this.accountIds.set(key, id);
    }
    return id;
  }
}

/** A date before 1970 or after tomorrow cannot be right. A day is allowed for time zones. */
function buyDay(cell: string, dayFirst = false): string | undefined {
  const day = parseDay(cell, { dayFirst });
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  return day && day >= '1970-01-01' && day <= tomorrow ? day : undefined;
}

/** Prices are rounded to cents in the files. */
const CENT = 0.01;

/**
 * The purchase price of one share. Rounding to cents is a lot for a share that costs a few cents, so the total cost is
 * used when it gives the same price apart from that rounding. If they differ a little, the file's own price counts. If
 * they are far apart, one of them was misread and there is no telling which.
 */
function pricePerShare(quantity: number, unitPrice?: number, totalCost?: number): number | 'contradiction' | undefined {
  const unit = usable(unitPrice);
  const exact = usable(totalCost === undefined ? undefined : totalCost / quantity);
  if (unit === undefined || exact === undefined) return unit ?? exact;
  if (Math.abs(exact - unit) <= CENT) return exact;
  // The total is rounded to cents too, which is a lot per share when there is only a fraction of one.
  return areFarApart(unit, exact, CENT + CENT / quantity) ? 'contradiction' : unit;
}

/**
 * More than a quarter apart, on top of `slack`. Fees on a small purchase, or a cost adjusted for a wash sale or returned
 * capital, can make a price times the quantity differ from the total by several percent. A misread number is usually off
 * by a factor of ten or more.
 */
export function areFarApart(a: number, b: number, slack = CENT): boolean {
  return Math.abs(a - b) > Math.max(a, b) * 0.25 + slack;
}

function usable(price: number | undefined): number | undefined {
  return price !== undefined && price > 0 && price <= MAX_AMOUNT ? price : undefined;
}

/** Removes the noise of floating point sums: 0.30000000000000004 -> 0.3. */
function round(n: number, digits: number): number {
  return Number(n.toPrecision(digits));
}
