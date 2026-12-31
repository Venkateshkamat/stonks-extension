import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { addIndianRow } from './india';
import { cellAt, clientNumber, dataRows, findTable } from './table';

/** The lines above the table hold the user's name, client ID and PAN. Only the client ID is read, for its last digits. */
export const fyers: BrokerFormat = {
  broker: 'Fyers',
  guide: { fileType: 'CSV', where: 'In Fyers, open Reports, then Statements, then Holdings statement, and download it as CSV.' },
  read(sheets) {
    const table = findTable(sheets, (c) => c.has('name', 'qty', 'buy price', 'isin') && c.hasAny('invested value', 'invested') && c.hasAny('previous close', 'current value', 'current'));
    if (!table) return undefined;
    const c = table.columns;
    const [name, isin, quantity, price, total] = [c.find('name'), c.find('isin'), c.find('qty'), c.find('buy price'), c.find('invested value', 'invested')];
    const file = new FileBuilder('Fyers');
    file.account = { number: clientNumber(table) };
    for (const row of dataRows(table, quantity)) {
      // NSE:HDFCBANK-EQ. The series at the end is dealt with when the symbol is looked up.
      const listing = cellAt(row, name);
      addIndianRow(file, {
        symbol: listing.replace(/^(?:NSE|BSE):/i, ''),
        isin: cellAt(row, isin),
        market: /^BSE:/i.test(listing) ? 'BSE' : 'NSE',
        quantity: cellAt(row, quantity),
        unitPrice: cellAt(row, price),
        totalCost: cellAt(row, total),
      });
    }
    return { kind: 'parsed', file: file.build() };
  },
};
