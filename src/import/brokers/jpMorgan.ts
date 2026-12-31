import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { cellAt, dataRows, findTable } from './table';
import { addUsRow } from './usRow';

const BROKER = 'J.P. Morgan / Chase';

/** Self-directed accounts. "Unit Cost" is per share, "Cost" is the total. */
export const jpMorgan: BrokerFormat = {
  broker: BROKER,
  guide: { fileType: 'CSV', where: 'On chase.com, open your investment account, show your positions, and look for a CSV export.' },
  read(sheets) {
    const table = findTable(sheets, (c) => c.has('asset strategy', 'ticker', 'quantity', 'unit cost', 'unrealized g/l amt'));
    if (!table) return undefined;
    const c = table.columns;
    const [strategy, ticker, cusip, description] = [c.find('asset strategy'), c.find('ticker'), c.find('cusip'), c.find('description')];
    const [quantity, unitPrice, total, bought] = [c.find('quantity'), c.find('unit cost'), c.find('cost'), c.find('acquisition date')];
    const currencies = [c.find('local ccy'), c.find('base ccy')];
    const file = new FileBuilder(BROKER);
    const end = table.rows.findIndex((row) => /^footnotes\b/i.test(row[0]));
    if (end > table.headerRow) table.rows = table.rows.slice(0, end);
    for (const row of dataRows(table, quantity)) {
      const symbol = cellAt(row, ticker) || cellAt(row, cusip);
      const name = cellAt(row, description);
      if (/^cash\b/i.test(cellAt(row, strategy))) {
        file.skip(symbol || name || 'Cash', 'cash');
        continue;
      }
      if (currencies.some((column) => !['', 'USD'].includes(cellAt(row, column).toUpperCase()))) {
        file.skip(symbol || name, 'other-market');
        continue;
      }
      addUsRow(file, {
        symbol,
        description: name,
        quantity: cellAt(row, quantity),
        unitPrice: cellAt(row, unitPrice),
        totalCost: cellAt(row, total),
        buyDate: cellAt(row, bought),
      });
    }
    return { kind: 'parsed', file: file.build() };
  },
};
