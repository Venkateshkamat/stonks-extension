import { AccountRef } from '../accounts';
import { parseAmount } from '../values';
import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { cellAt, dataRows, findTable } from './table';
import { addUsRow } from './usRow';

/** The file has the columns the user has on screen, so the price may not be there. */
export const tastytrade: BrokerFormat = {
  broker: 'tastytrade',
  guide: {
    fileType: 'CSV',
    where: 'In the tastytrade desktop app, open the Positions tab and click the CSV button.',
    caveat: 'Make sure the Trade Price column is shown first.',
  },
  read(sheets) {
    const table = findTable(sheets, (c) => c.has('account', 'symbol', 'type', 'quantity', 'exp date', 'dte', 'strike price', 'call/put'));
    if (!table) return undefined;
    const c = table.columns;
    const [account, symbol, type, quantity] = [c.find('account'), c.find('symbol'), c.find('type'), c.find('quantity')];
    const [price, total] = [c.find('trade price'), c.find('cost')];
    if (price === undefined && total === undefined) {
      return { kind: 'unsupported', broker: 'tastytrade', message: 'This file has no purchase price. In tastytrade, show the Trade Price column in your positions and export them again.' };
    }
    const file = new FileBuilder('tastytrade');
    for (const row of dataRows(table, quantity)) {
      const ref = accountRef(cellAt(row, account));
      const [name, kind] = [cellAt(row, symbol), cellAt(row, type).toUpperCase()];
      if (kind === 'STOCK' || kind === 'EQUITY') {
        const cost = paid(cellAt(row, total));
        addUsRow(file, { account: ref, symbol: name, description: '', quantity: cellAt(row, quantity), unitPrice: String(paid(cellAt(row, price)) ?? ''), totalCost: cost });
      } else if (name !== '' && kind !== '') {
        const reason = /FUTURE|CRYPTO/.test(kind) ? 'other-market' : /OPTION/.test(kind) ? 'option' : 'unreadable';
        file.skip(name, reason, ref);
      }
    }
    return { kind: 'parsed', file: file.build() };
  },
};

/** The column holds an account number (5WT12345) or the name the user gave the account. */
function accountRef(cell: string): AccountRef {
  const isNumber = /^\d+$/.test(cell) || (!cell.includes(' ') && (cell.match(/\d/g)?.length ?? 0) >= 4);
  return isNumber ? { number: cell } : { name: cell };
}

/** Prices are signed like cash: what was paid is negative, or has "db" (debit) after it. */
function paid(cell: string): number | undefined {
  const amount = parseAmount(cell.replace(/ ?(?:db|cr)$/i, ''));
  return amount === undefined ? undefined : Math.abs(amount);
}
