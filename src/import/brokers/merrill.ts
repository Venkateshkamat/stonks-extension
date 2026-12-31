import { parseAmount } from '../values';
import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { cellAt, dataRows, findTable } from './table';
import { addUsRow } from './usRow';

/** Merrill does not write the cost, but it does write the value and how much of that is gain. */
export const merrill: BrokerFormat = {
  broker: 'Merrill',
  guide: {
    fileType: 'CSV',
    where: "On Merrill's website, open Accounts, then Download Account Data, and download Holdings as CSV.",
    caveat: 'The purchase price is worked out from the value and the gain or loss in the file.',
  },
  read(sheets) {
    const table = findTable(sheets, (c) => c.has('symbol', 'cusip #', 'quantity', 'value ($)', 'unrealized gain/loss ($)'));
    if (!table) return undefined;
    const c = table.columns;
    const [symbol, description, quantity] = [c.find('symbol'), c.find('security description', 'description'), c.find('quantity')];
    const [value, gain, cusip] = [c.find('value ($)'), c.find('unrealized gain/loss ($)'), c.find('cusip #')];
    const [nickname, registration, number] = [c.find('account nickname'), c.find('account registration'), c.find('account #')];
    const file = new FileBuilder('Merrill');
    for (const row of dataRows(table, quantity)) {
      const [v, g] = [parseAmount(cellAt(row, value)), parseAmount(cellAt(row, gain))];
      addUsRow(file, {
        account: { name: cellAt(row, nickname) || cellAt(row, registration), number: cellAt(row, number) },
        // Without a ticker the CUSIP tells a bond from a cash program, which has neither.
        symbol: cellAt(row, symbol) || cellAt(row, cusip),
        description: cellAt(row, description),
        quantity: cellAt(row, quantity),
        totalCost: v === undefined || g === undefined ? undefined : v - g,
      });
    }
    return { kind: 'parsed', file: file.build() };
  },
};
