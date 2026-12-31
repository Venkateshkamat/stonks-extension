import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { cellAt, dataRows, findTable } from './table';
import { addUsRow } from './usRow';

/** The holdings file has one row per stock. The open tax lots file has one per purchase, which are put together here. */
export const m1: BrokerFormat = {
  broker: 'M1 Finance',
  guide: { fileType: 'CSV', where: 'On m1.com, open Invest, then Holdings, then the Download menu, and choose Open tax lots.' },
  read(sheets) {
    const table =
      findTable(sheets, (c) => c.has('symbol', 'quantity', 'avg. price', 'cost basis', 'unrealized gain ($)')) ??
      findTable(sheets, (c) => c.has('symbol', 'qty', 'cost basis', 'acq dt') && c.hasAny('m1 tax lot id', 'wash sale indicator'));
    if (!table) return undefined;
    const c = table.columns;
    const [symbol, description, quantity] = [c.find('symbol'), c.find('name'), c.find('quantity', 'qty')];
    const [unitPrice, total, bought] = [c.find('avg. price'), c.find('cost basis'), c.find('acq dt')];
    const file = new FileBuilder('M1 Finance');
    for (const row of dataRows(table, quantity)) {
      addUsRow(file, {
        symbol: cellAt(row, symbol),
        description: cellAt(row, description),
        quantity: cellAt(row, quantity),
        unitPrice: cellAt(row, unitPrice),
        totalCost: cellAt(row, total),
        buyDate: cellAt(row, bought),
      });
    }
    return { kind: 'parsed', file: file.build() };
  },
};
