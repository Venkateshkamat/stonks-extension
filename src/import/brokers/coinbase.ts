import { PositionHistory } from '../history';
import { normalizeHeader, parseAmount, parseDay } from '../values';
import { areFarApart, FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { coinSymbol, isForeignCode } from './instruments';
import { cellAt, Columns, dataRows, findTable, Table } from './table';

const set = (list: string): Set<string> => new Set(list.split(', '));

const BUYS = set('buy, advanced trade buy, advance trade buy');
/** Coins that are gone afterwards, whether sold, spent or sent away. */
const LEAVES = set(
  'sell, advanced trade sell, advance trade sell, retail simple dust, card spend, donation, admin debit, subscription, send, withdrawal, exchange deposit, pro deposit, prime deposit',
);
/** Coins given by Coinbase: they count as bought at the price of that moment. */
const INCOME = set(
  'rewards income, reward income, staking income, inflation reward, learning reward, coinbase earn, interest payout, subscription rebate, subscription rebates (24 hours)',
);
/** Coins that come from somewhere else: what was paid for them is not in the file. */
const ARRIVES = set('receive, deposit, exchange withdrawal, pro withdrawal, prime withdrawal');
/** Between the user's own balances at Coinbase, or from ETH2 to ETH, which are the same coin here. */
const INTERNAL = set('vault withdrawal, vault deposit, cash to savings, savings to cash, transfer, retail staking transfer, retail unstaking transfer, staking transfer, unstaking transfer, retail eth2 deprecation');

/** Coins that Coinbase writes differently than their symbol here. */
const RENAMED = new Map([['JUPITER', 'JUP'], ['LIGHTER', 'LIT'], ['MANTLE', 'MNT']]);
/** Coinbase's own tickers for coins without a price here: looked up, they would get the price of another coin. */
const NO_PRICE = set('JUP, LIT, NEX');
const UNREAD_CONVERSION = 'A conversion in this file could not be read, so amounts may be off.';
const UNREAD_ROW = 'A transaction in this file could not be read, so amounts may be off.';

/** Money and coins that stand for a dollar or euro: they have no profit to follow. */
const CASH = set('USD, EUR, GBP, CAD, AUD, SGD, CHF, JPY, INR, BRL, TRY, USDC, USDT, DAI, PYUSD, GUSD, BUSD, TUSD, USDP, USDS, PAX, EURC');

/** The transaction history. Its columns were renamed several times; older files have the currency in the titles. */
export const coinbase: BrokerFormat = {
  broker: 'Coinbase',
  guide: {
    fileType: 'CSV',
    where: 'On coinbase.com, open your profile, then Manage account, then Statements, and generate a custom statement as CSV.',
    caveat: 'Choose all assets, all transactions, and dates from the day you opened the account. Only accounts in US dollars can be imported.',
  },
  read(sheets) {
    const table = findTable(sheets, (c) => c.has('timestamp', 'transaction type', 'asset', 'quantity transacted') && (priceColumn(c) !== undefined || totalColumn(c) !== undefined));
    if (!table) return undefined;
    const file = new FileBuilder('Coinbase');
    file.account = { number: userId(table) };
    const coins = new Map<string, PositionHistory>();
    const historyOf = (coin: string): PositionHistory => {
      let history = coins.get(coin);
      if (!history) coins.set(coin, (history = new PositionHistory()));
      return history;
    };
    for (const row of readRows(table)) replay(row, historyOf, file);
    for (const [code, history] of coins) {
      const result = history.result();
      if (!result) continue;
      const symbol = RENAMED.get(code) ?? code;
      if (NO_PRICE.has(code)) file.skip(code, 'other-market');
      else if ('skip' in result) file.skip(symbol, result.skip);
      else file.add({ symbol, market: 'CRYPTO', quantity: result.quantity, unitPrice: result.buyPrice, buyDate: result.buyDate });
    }
    file.note('Coinbase gives a history, not a list of holdings, so these were worked out from your transactions. They are right only if the file starts on the day you opened the account.');
    file.note('Coins you sent to another wallet are not included.');
    return { kind: 'parsed', file: file.build() };
  },
};

/** The line "User,<name>,<id>" above the table says whose history this is. Only the ID is read, wherever it stands. */
function userId({ rows, headerRow }: Table): string | undefined {
  const user = rows.slice(0, headerRow).find((row) => normalizeHeader((row[0] ?? '').slice(0, 200)) === 'user');
  return user?.find((cell) => /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(cell));
}

interface Row {
  day: string | undefined;
  /** Sorts by time. */
  order: string;
  type: string;
  asset: string;
  quantity: number | undefined;
  /** What the amounts are in; '' when the row does not say. */
  currency: string;
  /** What the row is worth with fees, without its sign. */
  total: number | undefined;
  /** The total is nothing like the price times the quantity: one of them was misread. */
  isContradiction: boolean;
  notes: string;
}

/** Coinbase writes ETH2 for ether that is staked. */
const coinOf = (code: string): string => (code === 'ETH2' ? 'ETH' : code);

/** Sorts by the time of day, also when it is written with AM and PM. */
function timeOf(stamp: string): string {
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([AP]M))?/i.exec(stamp);
  if (!m) return '';
  const hour = m[4] ? (Number(m[1]) % 12) + (m[4].toUpperCase() === 'PM' ? 12 : 0) : Number(m[1]);
  return `${String(hour).padStart(2, '0')}:${m[2]}:${m[3] ?? '00'}`;
}

/**
 * How far the total and the price times the quantity may be apart on top of the usual quarter. Coinbase's lowest fee is
 * a few dollars, which is a lot for a small purchase, but a dollar's worth of coins never costs five dollars more.
 */
const feeSlack = (worth: number): number => Math.min(5, Math.max(1, worth));

const priceColumn = (c: Columns): number | undefined => c.find('price at transaction', 'spot price at transaction') ?? c.match(/^[a-z]{3} spot price at transaction$/);
const totalColumn = (c: Columns): number | undefined => c.find('total (inclusive of fees and/or spread)', 'total (inclusive of fees)', 'total') ?? c.match(/^[a-z]{3} total\b/);

/** The rows of the file, oldest first: older files start with the oldest row, newer ones with the newest. */
function readRows(table: Table): Row[] {
  const c = table.columns;
  const [time, type, asset, quantity, notes] = [c.find('timestamp'), c.find('transaction type'), c.find('asset'), c.find('quantity transacted'), c.find('notes')];
  const [currency, price, total] = [c.find('price currency', 'spot price currency'), priceColumn(c), totalColumn(c)];
  const titleCurrency = c.match(/^usd (?:spot price|total)\b/) === undefined ? 'other' : 'USD';
  const rows: Row[] = [];
  for (const cells of dataRows(table, quantity)) {
    // A row that moves coins is read even without a type: an unknown kind of row makes its coin unknown.
    if (cellAt(cells, type) === '' && (cellAt(cells, asset) === '' || cellAt(cells, quantity) === '')) continue;
    const stamp = cellAt(cells, time).slice(0, 64);
    const day = parseDay(stamp);
    const amount = parseAmount(cellAt(cells, quantity));
    const unit = parseAmount(cellAt(cells, price));
    // A row without a total still has the price of the moment.
    const byPrice = amount !== undefined && unit !== undefined ? Math.abs(amount * unit) : undefined;
    const worth = Math.abs(parseAmount(cellAt(cells, total)) ?? 0) || byPrice;
    const symbol = cellAt(cells, asset).toUpperCase();
    rows.push({
      day,
      order: `${day ?? ''} ${timeOf(stamp)}`,
      type: cellAt(cells, type).toLowerCase().replace(/\s+/g, ' '),
      asset: coinOf(symbol),
      quantity: amount,
      currency: currency === undefined ? titleCurrency : cellAt(cells, currency).toUpperCase(),
      total: worth,
      isContradiction: !!worth && !!byPrice && areFarApart(worth, byPrice, feeSlack(byPrice)),
      notes: cellAt(cells, notes).slice(0, 300),
    });
  }
  if (rows.length > 1 && rows[0].order > rows[rows.length - 1].order) rows.reverse();
  return rows.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
}

/** The other coin of a conversion, or of a trade of one coin for another. */
interface OtherSide {
  /** Undefined when the notes do not say which one. */
  coin?: string;
  amount?: number;
}

/** "Converted 0.5 ETH to 1,000.12 USDC" */
function convertedTo(notes: string): OtherSide {
  const m = /\bto ([^\s\d]*\d\S*) ([a-z0-9]+)/i.exec(notes);
  const coin = m ? coinSymbol(m[2]) : undefined;
  return coin ? { coin: coinOf(coin), amount: parseAmount(m![1]) } : {};
}

/** "Bought 10 ETH for 0.5 BTC on ETH-BTC at 0.05 BTC/ETH". Undefined for a trade for money. */
function paidWith({ notes, currency }: Row): OtherSide | undefined {
  // A coin can be what the price is in, and was then what paid. A currency that CASH does not list is still no coin.
  const isCoin = (code: string | undefined): boolean => !!code && !CASH.has(code) && !(code === currency && isForeignCode(code));
  const paid = /\b(?:[Bb]ought|[Ss]old) [\d.,]+ [A-Za-z0-9]+ for (?:[$€£₹] ?)?(\S*\d\S*) ([A-Z0-9]{2,15})\b/.exec(notes);
  const quote = /\bon [A-Z0-9]{2,15}-([A-Z0-9]{2,15})\b/.exec(notes)?.[1];
  if (isCoin(paid?.[2])) return { coin: coinOf(paid![2]), amount: parseAmount(paid![1]) };
  if (isCoin(quote)) return { coin: coinOf(quote!) };
  // 'other' stands for the currency of an old file whose titles name one that is not the dollar.
  return currency !== 'other' && isCoin(currency) && coinSymbol(currency) ? { coin: coinOf(currency) } : undefined;
}

function replay(row: Row, historyOf: (coin: string) => PositionHistory, file: FileBuilder): void {
  const { type, asset, day } = row;
  if (INTERNAL.has(type)) return;
  const cost = row.currency !== 'USD' && row.currency !== '' ? 'other-market' : row.currency === 'USD' && row.total ? row.total : 'no-price';

  const isCash = CASH.has(asset);
  if (isCash) file.skip('Cash and stablecoins', 'cash');
  const coin = coinSymbol(asset);
  if (!coin) file.skip(asset || type, 'unreadable');
  if (!asset) file.note(UNREAD_ROW);
  const history = isCash || !coin ? undefined : historyOf(coin);
  // The sign of the quantity says nothing about the direction: newer files have a minus for what leaves, older ones do not.
  const quantity = row.quantity === undefined ? undefined : Math.abs(row.quantity);

  const isBuy = BUYS.has(type);
  const isConversion = type === 'convert';
  const other = isConversion ? convertedTo(row.notes) : isBuy || /\bsell$/.test(type) ? paidWith(row) : undefined;
  if (other) {
    // Ether into staked ether, say: the same coin here.
    if (other.coin === coin) return;
    const otherHistory = other.coin && !CASH.has(other.coin) ? historyOf(other.coin) : undefined;
    const amount = other.amount === undefined ? undefined : Math.abs(other.amount);
    if (!other.coin) {
      if (quantity === undefined || day === undefined || row.isContradiction) history?.fail('unreadable');
      else history?.sell(quantity);
      file.skip(`Convert ${asset}`, 'unreadable');
      file.note(UNREAD_CONVERSION);
    } else if (!coin || quantity === undefined || day === undefined || row.isContradiction || (otherHistory && !amount)) {
      // One side that cannot be read makes both unknown.
      history?.fail('unreadable');
      otherHistory?.fail('unreadable');
    } else if (isBuy) {
      history?.buy(quantity, cost, day);
      otherHistory?.sell(amount!);
    } else {
      history?.sell(quantity);
      otherHistory?.buy(amount!, cost, day);
    }
    return;
  }

  if (quantity === undefined || day === undefined) return history?.fail('unreadable');
  if (quantity === 0) return;

  if (isBuy) {
    history?.buy(quantity, row.isContradiction ? 'unreadable' : cost, day);
  } else if (LEAVES.has(type)) {
    history?.sell(quantity);
  } else if (INCOME.has(type) || (type === 'receive' && /\bcoinbase (?:earn|rewards?|referral)\b/i.test(row.notes))) {
    // A reward with a minus is one that was taken back.
    if (row.quantity! < 0) history?.sell(quantity);
    else history?.buy(quantity, cost, day);
  } else if (ARRIVES.has(type)) {
    history?.buy(quantity, 'transferred', day);
  } else if (type === 'asset migration') {
    // A coin replaced by its successor: the old one goes, the new one comes without a price.
    if (row.quantity! < 0) history?.sell(quantity);
    else history?.buy(quantity, 'transferred', day);
  } else {
    history?.fail('incomplete-history');
  }
}
