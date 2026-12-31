import { AccountRef } from '../accounts';
import { normalizeHeader } from '../values';
import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { cellAt, dataRows, findTable, Table } from './table';
import { addUsRow } from './usRow';

/** "Price Paid $" is per share. The account is named in a summary above the table. */
export const etrade: BrokerFormat = {
  broker: 'E*TRADE',
  guide: { fileType: 'CSV', where: 'On etrade.com, open Accounts, then Portfolio, and choose Download above your positions.' },
  read(sheets) {
    const table = findTable(sheets, (c) => c.has('symbol', 'quantity') && c.hasAny('price paid $', 'price paid') && c.hasAny('last price $', 'total gain $', 'value $', "day's gain $") && !c.has('currency') && !c.has('ccy'));
    if (!table) return undefined;
    const c = table.columns;
    const [symbol, description] = [c.find('symbol'), c.find('description')];
    const [quantity, price] = [c.find('quantity'), c.find('price paid $', 'price paid')];
    const account = findAccount(table);
    const file = new FileBuilder('E*TRADE');
    for (const row of dataRows(table, quantity)) {
      addUsRow(file, {
        account,
        symbol: cellAt(row, symbol),
        description: cellAt(row, description),
        quantity: cellAt(row, quantity),
        unitPrice: cellAt(row, price),
      });
    }
    return { kind: 'parsed', file: file.build() };
  },
};

function findAccount({ rows, headerRow }: Table): AccountRef | undefined {
  const at = rows.findIndex((row, i) => i < headerRow && normalizeHeader(row[0] ?? '') === 'account' && normalizeHeader(row[1] ?? '') === 'net account value');
  if (at < 0 || at + 1 >= headerRow) return undefined;
  const text = rows[at + 1][0] ?? '';
  // The name must not end in a digit: "IRA 1234-5678" is one number, and its first digits must not stay.
  const m = /^(.*?[^\d\s-])\s*-\s*(\d{3,})$/.exec(text.slice(0, 200));
  return m ? { name: m[1], number: m[2] } : { name: text };
}
