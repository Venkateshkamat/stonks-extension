import { PositionHistory } from '../history';
import { SkipReason } from '../types';
import { parseAmount, parseDay } from '../values';
import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { usSymbol } from './instruments';
import { cellAt, dataRows, findTable, Table } from './table';

/**
 * Rows that never change how many shares are held: options (an assignment or exercise has its own Buy or Sell row for the
 * shares), dividends, interest, fees and transfers of money.
 */
const NO_SHARES = new Set(
  'BTO STO BTC STC OEXP OASGN OEXCS OEXER OCA CDIV MDIV LCAP CIL INT SLIP ACH RTP DCF DTAX AFEE DFEE GOLD GMPC MTCH MINT'.split(' '),
);
/** Shares that move without being bought or sold here: account transfers, gifts, mergers, spin-offs, exchanges, conversions. */
const MOVES = new Set(['ACATI', 'ACATO', 'REC', 'MRGS', 'SOFF', 'SXCH', 'CONV']);
const SPLITS = new Set(['SPL', 'SPR']);
const UNREAD_TRADE = 'A trade in this file could not be read, so amounts may be off.';

interface Row {
  day: string | undefined;
  account: string;
  symbol: string;
  code: string;
  quantityCell: string;
  /** Without its sign. */
  quantity: number | undefined;
  /** An "S" after the number, or a minus: shares that are taken away. */
  leaving: boolean;
  price: number | undefined;
  amount: number | undefined;
}

/** The account activity report: every trade since a date the user chose, but no list of what is held now. */
export const robinhood: BrokerFormat = {
  broker: 'Robinhood',
  guide: {
    fileType: 'CSV',
    where: 'In Robinhood, open Account, then Reports and statements, then Reports, and choose Generate new report.',
    caveat: 'Start on the day you opened the account, because holdings are worked out from the history. The report can take up to a day. Crypto is not in it.',
  },
  read(sheets) {
    const table = findTable(sheets, (c) => c.has('activity date', 'instrument', 'trans code', 'quantity', 'price', 'amount'));
    if (!table) return undefined;
    const file = new FileBuilder('Robinhood');
    const { rows, paidInCash } = readRows(table, file);
    const split = new Set(rows.filter((row) => SPLITS.has(row.code)).map(keyOf));
    for (const [key, { account, symbol, history }] of replay(rows)) {
      const result = history.result();
      const ref = { name: account };
      if (!result) continue;
      if ('skip' in result) file.skip(symbol, result.skip, ref);
      else {
        file.add({ account: ref, symbol, market: 'US', quantity: result.quantity, unitPrice: result.buyPrice, buyDate: result.buyDate });
        // The rows do not say how large the fraction was, so its part of the cost stays with the shares that are left.
        if (split.has(key) && paidInCash.has(key)) file.note(`${symbol}: a split paid out a fraction of a share in cash, so the purchase price may be a little high. Check it.`);
      }
    }
    file.note('Robinhood gives a history, not a list of holdings, so these were worked out from your trades. They are right only if the report starts on the day you opened the account.');
    file.note('Crypto is not in this file.');
    return { kind: 'parsed', file: file.build() };
  },
};

const keyOf = (row: { symbol: string; account: string }): string => `${row.symbol}|${row.account}`;

/** The rows that can change a position, oldest first, and the positions that got cash for a fraction of a share. */
function readRows(table: Table, file: FileBuilder): { rows: Row[]; paidInCash: Set<string> } {
  const c = table.columns;
  const [date, instrument, description, trans] = [c.find('activity date'), c.find('instrument'), c.find('description'), c.find('trans code')];
  const [quantity, price, amount, account] = [c.find('quantity'), c.find('price'), c.find('amount'), c.find('account type')];
  const rows: Row[] = [];
  const paidInCash = new Set<string>();
  let firstDay: string | undefined;
  let lastDay: string | undefined;
  for (const cells of dataRows(table, quantity)) {
    const code = cellAt(cells, trans).toUpperCase();
    const quantityCell = cellAt(cells, quantity);
    if (code === '' && quantityCell === '') continue;
    const day = parseDay(cellAt(cells, date));
    firstDay ??= day;
    lastDay = day ?? lastDay;
    const isTrade = code === 'BUY' || code === 'SELL';
    const amountCell = cellAt(cells, amount);
    const symbol = usSymbol(cellAt(cells, instrument).toUpperCase());
    if (code === 'CIL' && symbol) paidInCash.add(keyOf({ symbol, account: cellAt(cells, account) }));
    if (NO_SHARES.has(code)) continue;
    // Without a number of shares it is only money, such as the cash part of a merger. A split is never that.
    if (quantityCell === '' && !isTrade && !SPLITS.has(code) && (amountCell !== '' || !MOVES.has(code))) continue;
    // A row that may move shares and has no code, no usable symbol, or is a split without a number, must not vanish.
    if (!symbol || code === '' || (SPLITS.has(code) && quantityCell === '')) file.note(UNREAD_TRADE);
    if (!symbol) {
      file.skip(cellAt(cells, instrument) || cellAt(cells, description).split('\n')[0], 'unreadable', { name: cellAt(cells, account) });
      continue;
    }
    const shares = parseAmount(quantityCell.replace(/ ?S$/i, ''));
    rows.push({
      day,
      account: cellAt(cells, account),
      symbol,
      code,
      quantityCell,
      quantity: shares === undefined ? undefined : Math.abs(shares),
      leaving: /S$/i.test(quantityCell) || (shares ?? 0) < 0,
      price: parseAmount(cellAt(cells, price)),
      amount: parseAmount(amountCell),
    });
  }
  // The report lists the newest row first, also within a day. Turned round before sorting by day, which keeps that order.
  if (!(firstDay && lastDay && firstDay < lastDay)) rows.reverse();
  return { rows: rows.sort((a, b) => compare(a.day ?? '', b.day ?? '')), paidInCash };
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Position {
  account: string;
  symbol: string;
  history: PositionHistory;
}

function replay(all: Row[]): Map<string, Position> {
  const positions = new Map<string, Position>();
  const historyOf = (row: Row): PositionHistory => {
    let p = positions.get(keyOf(row));
    if (!p) positions.set(keyOf(row), (p = { account: row.account, symbol: row.symbol, history: new PositionHistory() }));
    return p.history;
  };

  const { rows, unmatched } = withoutCancelled(all);
  for (const row of unmatched) historyOf(row).fail('incomplete-history');

  // One split is several rows on the same day: the old shares out (their quantity ends in S) and the new ones in.
  const splits = new Map<string, { removed: number; added: number; done: boolean }>();
  const splitKey = (row: Row): string => `${row.code}|${row.day}|${keyOf(row)}`;
  for (const row of rows) {
    if (!SPLITS.has(row.code)) continue;
    const split = splits.get(splitKey(row)) ?? { removed: 0, added: 0, done: false };
    split[row.leaving ? 'removed' : 'added'] += row.quantity ?? NaN;
    splits.set(splitKey(row), split);
  }

  for (const row of rows) {
    const history = historyOf(row);
    if (row.day === undefined || row.quantity === undefined || row.code === '') {
      history.fail('unreadable');
    } else if (row.code === 'BUY') {
      history.buy(row.quantity, costOf(row), row.day);
    } else if (row.code === 'SELL') {
      history.sell(row.quantity);
    } else if (SPLITS.has(row.code)) {
      const split = splits.get(splitKey(row))!;
      if (split.done) continue;
      split.done = true;
      if (split.removed > 0 && split.added > 0) history.exchange(split.removed, split.added);
      else if (split.added > 0 && row.code === 'SPL') history.split(split.added);
      else history.fail('incomplete-history');
    } else if (MOVES.has(row.code)) {
      if (row.leaving || row.code === 'ACATO') history.sell(row.quantity);
      else history.buy(row.quantity, 'transferred', row.day);
    } else {
      // A code this does not know, with a number of shares: what is held afterwards cannot be told.
      history.fail('incomplete-history');
    }
  }
  return positions;
}

/** What a purchase cost, with fees. Shares booked as bought for nothing were a gift, so their cost is not known. */
function costOf(row: Row): number | SkipReason {
  const byPrice = (row.price ?? 0) * row.quantity!;
  const amount = Math.abs(row.amount ?? 0);
  if (amount === 0) return byPrice > 0 ? byPrice : 'transferred';
  // The price is rounded to cents. Beyond that the row contradicts itself, and either number could be the wrong one.
  const allowed = Math.max(1, amount * 0.01) + row.quantity! * 0.01;
  return byPrice > 0 && Math.abs(amount - byPrice) > allowed ? 'unreadable' : amount;
}

/**
 * Takes out every cancelled trade (BCXL, SCXL) together with the trade it cancels: the last one of the same size and
 * amount up to that day. The two can be in any order within a day. Cancellations that match nothing are returned.
 */
function withoutCancelled(rows: Row[]): { rows: Row[]; unmatched: Row[] } {
  const dropped = new Set<Row>();
  const trades = new Map<string, Row[]>();
  const waiting = new Map<string, Row[]>();
  const push = (map: Map<string, Row[]>, key: string, row: Row): void => {
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  };
  for (const row of rows) {
    const side = row.code === 'BUY' || row.code === 'BCXL' ? 'buy' : row.code === 'SELL' || row.code === 'SCXL' ? 'sell' : undefined;
    if (!side) continue;
    const key = `${side}|${row.quantity}|${Math.abs(row.amount ?? NaN)}|${row.symbol}|${row.account}`;
    const isCancel = row.code.endsWith('XL');
    const match = isCancel ? trades.get(key)?.pop() : waiting.get(`${row.day}|${key}`)?.pop();
    if (match) dropped.add(match).add(row);
    else if (isCancel) push(waiting, `${row.day}|${key}`, row);
    else push(trades, key, row);
  }
  const unmatched = [...waiting.values()].flat();
  for (const row of unmatched) dropped.add(row);
  return { rows: rows.filter((row) => !dropped.has(row)), unmatched };
}
