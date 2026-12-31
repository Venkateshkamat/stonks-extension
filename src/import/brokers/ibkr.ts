import { Market } from '../../types';
import { AccountRef } from '../accounts';
import { Sheet, SkipReason } from '../types';
import { parseAmount } from '../values';
import { FileBuilder, PositionRow } from './builder';
import { BrokerFormat } from './format';
import { coinSymbol, indianSymbol, parseIsin, usSymbol } from './instruments';
import { cellAt, Columns, findTable, Table, withoutShift } from './table';

const BROKER = 'Interactive Brokers';
const MARKET_OF = new Map<string, Market>([['USD', 'US'], ['INR', 'NSE']]);
/** Exchanges outside the US that also list shares priced in dollars. Their symbols can be another company's in the US. */
const FOREIGN = /^(?:LSE|EBS|SGX|SEHK|AEB|IBIS|SBF|BVME|TASE|MEXI|TSE|VENTURE|ASX|SWX|FWB)/;

export const ibkr: BrokerFormat = {
  broker: BROKER,
  guide: {
    fileType: 'CSV',
    where: 'In the Client Portal, open Performance & Reports, then Statements, and download an Activity statement as CSV.',
    caveat: 'Choose English as the language. Only US and Indian stocks and coins in US dollars are imported.',
  },
  read(sheets) {
    return readActivity(sheets) ?? readFlex(sheets);
  },
};

/** What both kinds of file say about a position. */
interface IbkrRow {
  account?: AccountRef;
  category: string;
  currency: string;
  symbol: string;
  name: string;
  isin: string;
  exchange: string;
  quantity: number | undefined;
  unitPrice?: number;
  totalCost?: number;
}

/** The activity statement: many sections in one file, each line starting with the section's name and Header or Data. */
function readActivity(sheets: Sheet[]): ReturnType<BrokerFormat['read']> {
  const rows = sheets[0]?.rows ?? [];
  const isStatement = rows.slice(0, 40).some((row) => row[0] === 'Statement' && row[1] === 'Header');
  if (!isStatement && !rows.some((row) => row[0] === 'Open Positions' && row[1] === 'Header' && row.includes('Cost Price'))) return undefined;

  const details = new Map<string, { isin: string; exchange: string; name: string }>();
  let columns = new Columns([]);
  let section = '';
  let alias = '';
  let number = '';
  const positions: Array<{ level: string; row: IbkrRow }> = [];
  for (const cells of rows) {
    if (cells[1] === 'Header') {
      section = cells[0];
      columns = new Columns(cells);
      continue;
    }
    if (cells[1] !== 'Data' || cells[0] !== section) continue;
    const row = withoutShift(cells, columns.width, columns.find('quantity'));
    const cell = (...titles: string[]): string => cellAt(row, columns.find(...titles));
    if (section === 'Account Information') {
      if (cell('field name') === 'Account') number = oneAccount(cell('field value'));
      else if (cell('field name') === 'Account Alias') alias = cell('field value');
    }
    if (section === 'Financial Instrument Information') {
      // One line can name a stock twice, "FB, META".
      for (const symbol of cell('symbol').split(',')) details.set(symbol.trim(), { isin: cell('security id'), exchange: cell('listing exch'), name: cell('description') });
    }
    if (section === 'Open Positions') {
      positions.push({
        level: cell('datadiscriminator').toLowerCase(),
        row: {
          account: { number: cell('account') },
          category: cell('asset category'),
          currency: cell('currency'),
          symbol: cell('symbol'),
          name: '',
          isin: '',
          exchange: '',
          quantity: parseAmount(cell('quantity')),
          unitPrice: parseAmount(cell('cost price')),
          totalCost: parseAmount(cell('cost basis')),
        },
      });
    }
  }
  const file = new FileBuilder(BROKER);
  // Each position is there as a summary, and again for every purchase when the user asked for lots.
  for (const { row } of countedOnce(positions, file)) {
    addRow(file, { ...row, ...details.get(row.symbol), account: { number: row.account?.number || number, name: alias } });
  }
  if (positions.length === 0) return { kind: 'empty', message: 'This Interactive Brokers statement has no open positions in it. Download an Activity statement that includes them.' };
  return { kind: 'parsed', file: file.build() };
}

/**
 * The account a statement is of: "U1234567", "U1234567F" or masked, "U***1234", perhaps with "(Custom Consolidated)". ''
 * for "All", "Multiple" and a list of several, where no one number is right for a position.
 */
function oneAccount(text: string): string {
  // It stands by itself: "u1234@example.com" is not an account.
  const found = text.slice(0, 200).match(/(?<![\w@.+-])[A-Z]{1,3}[\d*]*\d{4}[A-Z]?(?![\w@.-])/gi) ?? [];
  return found.length === 1 ? found[0] : '';
}

const isFlexHeader = (c: Columns): boolean =>
  c.has('symbol') && c.hasAny('position', 'quantity') && c.hasAny('costbasisprice', 'costbasismoney', 'cost basis price', 'cost basis money') && c.hasAny('assetclass', 'assetcategory', 'asset class') && c.hasAny('currencyprimary', 'currency');

/** A Flex query with the section Open Positions. */
function readFlex(sheets: Sheet[]): ReturnType<BrokerFormat['read']> {
  const table = findTable(sheets, isFlexHeader);
  if (!table) return undefined;
  const file = new FileBuilder(BROKER);
  for (const { row } of countedOnce(flexRows(table), file)) addRow(file, row);
  return { kind: 'parsed', file: file.build() };
}

function flexRows({ rows, headerRow, columns }: Table): Array<{ level: string; row: IbkrRow }> {
  const found: Array<{ level: string; row: IbkrRow }> = [];
  for (const cells of rows.slice(headerRow + 1)) {
    // A query with several sections repeats the header for each; what follows a different one is not positions.
    if (cells.includes('Symbol')) {
      const next = new Columns(cells);
      if (!isFlexHeader(next)) break;
      columns = next;
      continue;
    }
    const row = withoutShift(cells, columns.width, columns.find('position', 'quantity'));
    const cell = (...titles: string[]): string => cellAt(row, columns.find(...titles));
    if (cell('symbol') === '') continue;
    const quantity = parseAmount(cell('position', 'quantity'));
    const isShort = /^short$/i.test(cell('side'));
    found.push({
      level: cell('levelofdetail', 'level of detail').toLowerCase(),
      row: {
        account: { number: cell('clientaccountid', 'client account id'), name: cell('accountalias', 'account alias') },
        category: cell('assetclass', 'assetcategory', 'asset class'),
        currency: cell('currencyprimary', 'currency'),
        symbol: cell('symbol'),
        name: cell('description'),
        isin: cell('isin'),
        exchange: cell('listingexchange', 'listing exchange'),
        quantity: isShort && quantity !== undefined ? -Math.abs(quantity) : quantity,
        unitPrice: parseAmount(cell('costbasisprice', 'cost basis price')),
        totalCost: parseAmount(cell('costbasismoney', 'cost basis money')),
      },
    });
  }
  return found;
}

type Positioned = { level: string; row: IbkrRow };

/** Levels of rows that are about something else than what is held now, without spaces and underscores. */
const NOT_HELD = /^(?:closedlot|washsale|subtotal|total|order|execution|trade|symbolsummary|assetsummary)$/;

/**
 * Leaves out the single purchases of a position that is also there as a summary. A column says which rows are which. It
 * can be left out of the file, and then a symbol that is there more than once is left out: a total and one lot cannot be
 * told from two equal lots. So is a symbol with a level that is not known and no summary: its shares could be missing.
 */
function countedOnce(all: Positioned[], file: FileBuilder): Positioned[] {
  const groups = new Map<string, Positioned[]>();
  for (const p of all) {
    const level = p.level.replace(/[\s_]+/g, '');
    if (NOT_HELD.test(level)) continue;
    const { account, category, currency, symbol } = p.row;
    const key = JSON.stringify([account?.number, account?.name, category, currency, symbol]);
    const group = groups.get(key);
    if (group) group.push({ level, row: p.row });
    else groups.set(key, [{ level, row: p.row }]);
  }
  return [...groups.values()].flatMap((group) => {
    const summaries = group.filter((p) => p.level === 'summary');
    if (summaries.length > 0 && group.every((p) => p.level !== '')) return summaries;
    if (group.every((p) => p.level === 'lot') || (group.length === 1 && group[0].level === '')) return group;
    const { symbol, account } = group[0].row;
    file.skip(symbol, 'unreadable', account);
    file.note(
      group.some((p) => !/^(?:summary|lot)?$/.test(p.level))
        ? 'Some rows in this file do not say clearly what they are, so their symbols were left out.'
        : 'Some symbols are in this file more than once and it does not say which rows are totals, so they were left out.',
    );
    return [];
  });
}

function addRow(file: FileBuilder, row: IbkrRow): void {
  const label = row.symbol || row.name;
  const base: Omit<PositionRow, 'symbol' | 'market'> = {
    account: row.account,
    name: row.name,
    isin: parseIsin(row.isin),
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    totalCost: row.totalCost,
    label,
  };
  if (row.quantity === 0) return;
  const kind = kindOf(row.category);
  if (kind !== 'stock' && kind !== 'coin') return file.skip(label, kind, row.account);

  const market = kind === 'coin' && row.currency === 'USD' ? 'CRYPTO' : MARKET_OF.get(row.currency);
  if (!market || (kind === 'coin' && market !== 'CRYPTO') || FOREIGN.test(row.exchange)) return file.skip(label, 'other-market', row.account);
  const symbol = market === 'US' ? usSymbol(row.symbol) : market === 'NSE' ? indianSymbol(row.symbol) : coinSymbol(row.symbol);
  if (!symbol) return file.skip(label, 'unreadable', row.account);
  file.add({ ...base, symbol, market });
}

/** The statement writes "Equity and Index Options" where a Flex file writes OPT. */
function kindOf(category: string): 'stock' | 'coin' | SkipReason {
  if (/option|warrant|^(?:OPT|FOP|FSFOP|WAR|IOPT)$/i.test(category)) return 'option';
  if (/bond|bill|fixed income/i.test(category)) return 'bond';
  if (/forex|^cash$/i.test(category)) return 'cash';
  if (/crypto/i.test(category)) return 'coin';
  if (/^stocks?$|^stk$|^etfs?$|fund/i.test(category)) return 'stock';
  return /future|^fut$|^cfds?$/i.test(category) ? 'other-market' : 'unreadable';
}
