import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { cellAt, dataRows, findTable } from './table';
import { addUsRow } from './usRow';

/** The "Portfolio_Positions" file. It has both the total and the average cost of each position. */
export const fidelity: BrokerFormat = {
  broker: 'Fidelity',
  guide: { fileType: 'CSV', where: 'On fidelity.com, open Accounts & Trade, then Portfolio, then Positions, and choose Download.' },
  read(sheets) {
    const table = findTable(
      sheets,
      (c) => c.has('symbol', 'quantity') && c.hasAny('account name', 'account number') && c.hasAny('average cost basis', 'cost basis total') && c.hasAny('percent of account', 'last price change', "today's gain/loss dollar"),
    );
    if (!table) return undefined;
    const c = table.columns;
    const [name, number, symbol, description] = [c.find('account name'), c.find('account number'), c.find('symbol'), c.find('description')];
    const [quantity, average, total] = [c.find('quantity'), c.find('average cost basis'), c.find('cost basis total')];
    const file = new FileBuilder('Fidelity');
    if (number === undefined) file.note('This file has no account numbers, so accounts with the same name are shown as one.');
    for (const row of dataRows(table, quantity)) {
      addUsRow(file, {
        account: { name: cellAt(row, name), number: cellAt(row, number) },
        symbol: cellAt(row, symbol),
        description: cellAt(row, description),
        quantity: cellAt(row, quantity),
        unitPrice: cellAt(row, average),
        totalCost: cellAt(row, total),
      });
    }
    return { kind: 'parsed', file: file.build() };
  },
};
