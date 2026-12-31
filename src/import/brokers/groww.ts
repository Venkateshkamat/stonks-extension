import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { addIndianRow } from './india';
import { cellAt, clientNumber, dataRows, findTable } from './table';

/** The stocks statement. It names stocks by company and ISIN, without a symbol. */
export const groww: BrokerFormat = {
  broker: 'Groww',
  guide: { fileType: 'Excel', where: 'In Groww, open your profile, then Reports, and under Holdings download the Stocks-Holding statement.' },
  read(sheets) {
    const table = findTable(sheets, (c) => c.has('stock name', 'isin', 'quantity', 'average buy price'));
    if (!table) {
      const funds = findTable(sheets, (c) => c.has('scheme name', 'units') && c.hasAny('amc', 'folio no'));
      return funds && { kind: 'unsupported', broker: 'Groww', message: 'This Groww file lists mutual funds, which cannot be imported. Download the holdings statement for stocks instead.' };
    }
    const c = table.columns;
    const [name, isin, quantity, price, total] = [c.find('stock name'), c.find('isin'), c.find('quantity'), c.find('average buy price'), c.find('buy value')];
    const file = new FileBuilder('Groww');
    file.account = { number: clientNumber(table) };
    for (const row of dataRows(table, quantity)) {
      addIndianRow(file, { name: cellAt(row, name), isin: cellAt(row, isin), quantity: cellAt(row, quantity), unitPrice: cellAt(row, price), totalCost: cellAt(row, total) });
    }
    return { kind: 'parsed', file: file.build() };
  },
};
