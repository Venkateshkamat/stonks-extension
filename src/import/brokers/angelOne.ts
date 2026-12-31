import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { addIndianRow } from './india';
import { cellAt, clientNumber, dataRows, findTable } from './table';

/** Names stocks by company and ISIN, without a symbol. "Total Quantity" includes pledged shares. */
export const angelOne: BrokerFormat = {
  broker: 'Angel One',
  guide: {
    fileType: 'Excel',
    where: 'In the Angel One app, open Portfolio, choose Equity, and tap the download button at the top right.',
    caveat: 'The file may be locked with a password. Open it in Excel and save it without one first.',
  },
  read(sheets) {
    const table = findTable(sheets, (c) => c.has('isin', 'total quantity', 'avg trading price'));
    if (!table) return undefined;
    const c = table.columns;
    const [name, isin, quantity, price, total] = [c.find('company name'), c.find('isin'), c.find('total quantity'), c.find('avg trading price'), c.find('invested value')];
    const file = new FileBuilder('Angel One');
    file.account = { number: clientNumber(table) };
    for (const row of dataRows(table, quantity)) {
      addIndianRow(file, { name: cellAt(row, name), isin: cellAt(row, isin), quantity: cellAt(row, quantity), unitPrice: cellAt(row, price), totalCost: cellAt(row, total) });
    }
    return { kind: 'parsed', file: file.build() };
  },
};
