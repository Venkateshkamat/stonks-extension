import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { addIndianRow } from './india';
import { cellAt, dataRows, findTable } from './table';

/**
 * "Stock Symbol" is ICICI's own code and can be the NSE symbol of a different company, so it is never used, not even
 * when the ISIN cannot be read.
 */
export const iciciDirect: BrokerFormat = {
  broker: 'ICICI Direct',
  guide: { fileType: 'CSV', where: 'On icicidirect.com, open Portfolio, then Stocks, click Download, and choose Summary as CSV.' },
  read(sheets) {
    const table = findTable(sheets, (c) => c.has('stock symbol', 'isin code', 'average cost price') && c.hasAny('qty', 'quantity'));
    if (!table) return undefined;
    const c = table.columns;
    const [name, isin, quantity, price, total] = [c.find('company name'), c.find('isin code'), c.find('qty', 'quantity'), c.find('average cost price'), c.find('value at cost')];
    const file = new FileBuilder('ICICI Direct');
    for (const row of dataRows(table, quantity)) {
      addIndianRow(file, { name: cellAt(row, name), isin: cellAt(row, isin), quantity: cellAt(row, quantity), unitPrice: cellAt(row, price), totalCost: cellAt(row, total) });
    }
    return { kind: 'parsed', file: file.build() };
  },
};
