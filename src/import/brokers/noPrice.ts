import { BrokerFormat } from './format';
import { Columns, findTable } from './table';

/** A Vanguard-like file with a cost column is not refused: the user can match its columns. */
const hasCost = (c: Columns): boolean => c.match(/\bcost\b|\b(?:buy|purchase|average|avg\.?) price\b/) !== undefined;

function withoutPrice(broker: string, isHeader: (columns: Columns) => boolean, extra = ''): BrokerFormat {
  const message = `${broker} leaves the purchase price out of its file, so these holdings cannot be imported.${extra}`;
  return { broker, read: (sheets) => findTable(sheets, (c) => isHeader(c) && !hasCost(c)) && { kind: 'unsupported', broker, message } };
}

/** Brokers whose file does not say what was paid. They are recognised so that the user learns why it does not work. */
export const vanguard = withoutPrice(
  'Vanguard',
  (c) => c.has('investment name', 'symbol', 'shares', 'share price', 'total value') || c.has('plan name', 'fund name', 'shares', 'price', 'total value'),
);

const DAY_PRICE = ' The price in it is that of the day of the statement.';
export const upstox = withoutPrice('Upstox', (c) => c.has('isin', 'scrip name', 'current qty') && c.hasAny('rate', 'valuation'), DAY_PRICE);
export const dhan = withoutPrice('Dhan', (c) => c.has('scrip name', 'isin code', 'free holding') && c.hasAny('closing price', 'valuation'), DAY_PRICE);
