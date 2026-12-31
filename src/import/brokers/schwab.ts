import { AccountRef } from '../accounts';
import { FileBuilder } from './builder';
import { BrokerFormat } from './format';
import { cellAt, Columns, findTable, isSingleCell, withoutShift } from './table';
import { addUsRow } from './usRow';

const isHeader = (c: Columns): boolean =>
  c.has('symbol', 'description', 'cost basis', 'security type') && c.hasAny('qty', 'quantity') && c.hasAny('reinvest', 'reinvest dividends', '% of account', '% of acct', 'ratings');

/**
 * The positions of one account, or of all of them: then every account has its own title line and header.
 * "Cost Basis" is what the whole position cost, not the price of one share.
 */
export const schwab: BrokerFormat = {
  broker: 'Schwab',
  guide: {
    fileType: 'CSV',
    where: 'On schwab.com, open Accounts, then Positions, and choose Export.',
    caveat: 'The file has the accounts you have selected on that page.',
  },
  read(sheets) {
    const table = findTable(sheets, isHeader);
    if (!table) return undefined;
    const file = new FileBuilder('Schwab');
    let title = '';
    let account: AccountRef = {};
    let columns = table.columns;
    table.rows.forEach((cells, i) => {
      if (isSingleCell(cells)) {
        title = cells.find((cell) => cell !== '') ?? '';
        const ref = parseTitle(title);
        if (i > table.headerRow && ref.number) account = ref;
        return;
      }
      if (i < table.headerRow) return;
      if (cells.includes('Symbol') || i === table.headerRow) {
        const next = new Columns(cells);
        if (isHeader(next)) {
          columns = next;
          account = parseTitle(title);
          return;
        }
      }
      const row = withoutShift(cells, columns.width, columns.find('qty', 'quantity'));
      addUsRow(file, {
        account,
        symbol: cellAt(row, columns.find('symbol')),
        description: cellAt(row, columns.find('description')),
        type: cellAt(row, columns.find('security type')),
        quantity: cellAt(row, columns.find('qty', 'quantity')),
        totalCost: cellAt(row, columns.find('cost basis')),
      });
    });
    return { kind: 'parsed', file: file.build() };
  },
};

/** "Positions for account Individual ...000 as of 04:10 PM ET, 2025/01/15" or "Roth IRA ...222" */
function parseTitle(title: string): AccountRef {
  const text = title.slice(0, 200).replace(/^positions for (?:account )?/i, '').replace(/ as of .*$/i, '').trim();
  const m = /^(.*?)[ -]*(?:\.{2,}|…|[xX*]{2,}-?)(\d+)$/.exec(text);
  return m ? { name: m[1], number: m[2] } : { name: text };
}
