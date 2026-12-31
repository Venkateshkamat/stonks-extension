import * as assert from 'assert';
import { PositionHistory } from '../../src/import/history';
import { interpretSheets } from '../../src/import/interpret';
import { readImportFile } from '../../src/import/readFile';
import { ParsedFile } from '../../src/import/types';
import { COINBASE_HEADER, ROBINHOOD_HEADER, SAMPLES } from '../importSamples';

function read(name: string, bytes: Uint8Array): ParsedFile {
  const r = interpretSheets(readImportFile(name, bytes), name);
  assert.strictEqual(r.kind, 'parsed', JSON.stringify(r));
  return (r as { file: ParsedFile }).file;
}
const held = (file: ParsedFile): unknown[] => file.holdings.map((h) => [h.symbol, h.quantity, h.buyPrice, h.buyDate]);
const left = (file: ParsedFile): string[] => file.skipped.map((s) => `${s.label}: ${s.reason}`);

/** Expected numbers in this file are worked out by hand; the sums are in the comments. */
describe('positions from a history', () => {
  const near = (h: PositionHistory, quantity: number, price: number, day: string): void => {
    const r = h.result() as { quantity: number; buyPrice: number; buyDate?: string };
    assert.ok(Math.abs(r.quantity - quantity) < 1e-9 && Math.abs(r.buyPrice - price) < 1e-9, JSON.stringify(r));
    assert.strictEqual(r.buyDate, day);
  };

  it('sells the oldest shares first, also in parts', () => {
    const h = new PositionHistory();
    h.buy(10, 100, 'd1');
    h.buy(10, 200, 'd2');
    h.sell(4);
    near(h, 16, 16.25, 'd1'); // 6 at $10 and 10 at $20: $260 / 16
    h.sell(7);
    near(h, 9, 20, 'd2');
    h.sell(9);
    assert.strictEqual(h.result(), undefined);
    h.buy(1, 5, 'd3');
    near(h, 1, 5, 'd3');
  });

  it('spreads a split over what is held then, not over later shares', () => {
    const h = new PositionHistory();
    h.buy(2, 600, 'd1');
    h.split(8);
    near(h, 10, 60, 'd1');
    h.buy(5, 350, 'd2');
    near(h, 15, 950 / 15, 'd1');
    h.sell(10);
    near(h, 5, 70, 'd2');
    h.split(5);
    near(h, 10, 35, 'd2');
  });

  it('is unknown for good once more is sold than was bought', () => {
    const h = new PositionHistory();
    h.buy(5, 50);
    h.sell(6);
    h.buy(10, 100);
    assert.deepStrictEqual(h.result(), { skip: 'incomplete-history' });
  });

  it('is unknown only while shares without a price are held', () => {
    const h = new PositionHistory();
    h.buy(10, 'transferred', 'd1');
    h.buy(5, 100, 'd2');
    h.sell(9);
    assert.deepStrictEqual(h.result(), { skip: 'transferred' });
    h.sell(1);
    near(h, 5, 20, 'd2');
  });

  it('ignores what rounding leaves behind', () => {
    const h = new PositionHistory();
    for (let i = 0; i < 3; i++) h.buy(0.333333, 10);
    h.sell(1); // 0.000001 more than the parts add up to
    assert.strictEqual(h.result(), undefined);
    for (let i = 0; i < 10; i++) h.buy(0.1, 1);
    h.sell(1);
    assert.strictEqual(h.result(), undefined);
  });

  it('refuses a split of nothing and shares that do not match a reverse split', () => {
    const a = new PositionHistory();
    a.split(5);
    assert.deepStrictEqual(a.result(), { skip: 'incomplete-history' });
    const b = new PositionHistory();
    b.buy(90, 90);
    b.exchange(100, 10);
    assert.deepStrictEqual(b.result(), { skip: 'incomplete-history' });
  });
});

describe('Robinhood activity', () => {
  /** Rows as [day, symbol, code, quantity, price, amount], oldest first; the file has them the other way round. */
  type Row = [string, string, string, string, string, string];
  const file = (rows: Row[], newestFirst = true): ParsedFile => {
    const text = rows.map(([day, symbol, code, ...rest]) => `${day},${day},${day},${symbol},"Name\nCUSIP: 000000000",${code},${rest.map((c) => `"${c}"`).join(',')}`);
    return read('robinhood.csv', Buffer.from([ROBINHOOD_HEADER, ...(newestFirst ? text.reverse() : text)].join('\n')));
  };

  it('reads trades, ignores money rows and explains what it did', () => {
    const f = read('robinhood.csv', SAMPLES.robinhood.bytes);
    // 5 of the first 10 are left at $40, and 10 at $45: $650 / 15
    assert.deepStrictEqual(held(f), [['HOOD', 15, 43.33333333, '2025-02-03']]);
    assert.deepStrictEqual(f.skipped, []);
    assert.deepStrictEqual(f.notes, [
      'Robinhood gives a history, not a list of holdings, so these were worked out from your trades. They are right only if the report starts on the day you opened the account.',
      'Crypto is not in this file.',
    ]);
  });

  it('turns the order round within one day too', () => {
    const rows: Row[] = [
      ['5/1/2025', 'KO', 'Buy', '10', '$10.00', '($100.00)'],
      ['5/1/2025', 'KO', 'Buy', '10', '$12.00', '($120.00)'],
      ['5/1/2025', 'KO', 'Sell', '10', '$13.00', '$130.00'],
    ];
    assert.deepStrictEqual(held(file(rows)), [['KO', 10, 12, '2025-05-01']]);
    const twoDays: Row[] = [...rows, ['5/2/2025', 'KO', 'buy', '10', '$14.00', '($140.00)']];
    assert.deepStrictEqual(held(file(twoDays)), [['KO', 20, 13, '2025-05-01']]);
    assert.deepStrictEqual(held(file(twoDays, false)), [['KO', 20, 13, '2025-05-01']], 'a file that starts with the oldest row');
  });

  it('counts fees as part of the cost', () => {
    assert.deepStrictEqual(held(file([['5/1/2025', 'KO', 'BUY', '100', '$0.50', '($50.10)']])), [['KO', 100, 0.501, '2025-05-01']]);
  });

  it('applies a split', () => {
    const f = file([
      ['1/2/2025', 'KO', 'Buy', '3', '$300.00', '($900.00)'],
      ['1/3/2025', 'KO', 'Sell', '1', '$310.00', '$310.00'],
      ['2/3/2025', 'KO', 'SPL', '8', '', ''], // 2 shares become 10, for the same $600
      ['3/3/2025', 'KO', 'Buy', '5', '$70.00', '($350.00)'],
    ]);
    assert.deepStrictEqual(held(f), [['KO', 15, 63.33333333, '2025-01-02']]); // $950 / 15
  });

  it('applies a reverse split, whichever of its rows comes first', () => {
    const buys: Row[] = [['1/2/2025', 'KO', 'Buy', '60', '$2.00', '($120.00)'], ['1/3/2025', 'KO', 'Buy', '40', '$3.00', '($120.00)']];
    const out: Row = ['2/3/2025', 'KO', 'SPR', '100S', '', ''];
    const into: Row = ['2/3/2025', 'KO', 'SPR', '10', '', ''];
    const sale: Row = ['3/3/2025', 'KO', 'Sell', '6', '$25.00', '$150.00'];
    // 6 new shares for $120 and 4 for $120. The first 6 are sold.
    for (const split of [[out, into], [into, out]]) assert.deepStrictEqual(held(file([...buys, ...split, sale])), [['KO', 4, 30, '2025-01-03']]);
    for (const half of [out, into]) assert.deepStrictEqual(left(file([...buys, half])), ['KO: incomplete-history']);
  });

  it('takes cancelled trades out', () => {
    const f = file([
      ['1/2/2025', 'KO', 'Buy', '10', '$50.00', '($500.00)'],
      ['1/2/2025', 'KO', 'BCXL', '10', '$50.00', '$500.00'],
      ['1/2/2025', 'KO', 'Buy', '10', '$51.00', '($510.00)'],
      ['1/3/2025', 'KO', 'Sell', '4', '$55.00', '$220.00'],
      ['1/4/2025', 'KO', 'SCXL', '4', '$55.00', '($220.00)'],
    ]);
    assert.deepStrictEqual(held(f), [['KO', 10, 51, '2025-01-02']]);
    const sameDay = file([['1/2/2025', 'KO', 'BCXL', '10', '$50.00', '$500.00'], ['1/2/2025', 'KO', 'Buy', '10', '$50.00', '($500.00)'], ['1/2/2025', 'KO', 'Buy', '1', '$51.00', '($51.00)']]);
    assert.deepStrictEqual(held(sameDay), [['KO', 1, 51, '2025-01-02']]);
    const unknown = file([['1/2/2025', 'KO', 'Buy', '10', '$50.00', '($500.00)'], ['1/2/2025', 'KO', 'BCXL', '9', '$50.00', '$450.00']]);
    assert.deepStrictEqual([held(unknown), left(unknown)], [[], ['KO: incomplete-history']]);
  });

  it('leaves out shares that arrived without a price while some are held', () => {
    const start: Row[] = [['1/2/2025', 'KO', 'ACATI', '10', '', ''], ['1/3/2025', 'KO', 'Buy', '5', '$20.00', '($100.00)']];
    const partly = file([...start, ['1/4/2025', 'KO', 'Sell', '4', '$21.00', '$84.00']]);
    assert.deepStrictEqual([held(partly), left(partly)], [[], ['KO: transferred']]);
    assert.deepStrictEqual(held(file([...start, ['1/4/2025', 'KO', 'Sell', '10', '$21.00', '$210.00']])), [['KO', 5, 20, '2025-01-03']]);
    for (const code of ['REC', 'SOFF', 'MRGS', 'SXCH', 'CONV']) assert.deepStrictEqual(left(file([['1/2/2025', 'KO', code, '1', '', '']])), ['KO: transferred'], code);
    assert.deepStrictEqual(left(file([['1/2/2025', 'KO', 'Buy', '1', '$0.00', '$0.00']])), ['KO: transferred'], 'a free share');
  });

  it('counts shares that leave without a sale', () => {
    const buy: Row = ['1/2/2025', 'KO', 'Buy', '10', '$20.00', '($200.00)'];
    assert.deepStrictEqual(held(file([buy, ['1/3/2025', 'KO', 'ACATO', '4', '', '']])), [['KO', 6, 20, '2025-01-02']]);
    const other: Row = ['1/2/2025', 'PEP', 'Buy', '1', '$90.00', '($90.00)'];
    const merged = file([buy, other, ['1/3/2025', 'KO', 'MRGS', '10S', '', ''], ['1/3/2025', 'KO', 'MRGS', '', '', '$250.00']]);
    assert.deepStrictEqual([held(merged), left(merged)], [[['PEP', 1, 90, '2025-01-02']], []]);
  });

  it('skips a symbol with more sold than bought, and one with an unknown code that has a quantity', () => {
    const f = file([
      ['1/2/2025', 'KO', 'Sell', '5', '$20.00', '$100.00'],
      ['1/3/2025', 'KO', 'Buy', '9', '$20.00', '($180.00)'],
      ['1/3/2025', 'PEP', 'Buy', '1', '$90.00', '($90.00)'],
      ['1/4/2025', 'PEP', 'ZZZZ', '1', '', ''],
      ['1/4/2025', 'AMD', 'Buy', '1', '$90.00', '($90.00)'],
      ['1/5/2025', 'AMD', 'ZZZZ', '', '', '$3.00'],
    ]);
    assert.deepStrictEqual(held(f), [['AMD', 1, 90, '2025-01-04']]);
    assert.deepStrictEqual(left(f).sort(), ['KO: incomplete-history', 'PEP: incomplete-history']);
  });

  it('ignores options, but counts the shares of an assignment', () => {
    const f = file([
      ['1/2/2025', 'KO', 'STO', '1', '$1.00', '$99.95'],
      ['1/9/2025', 'KO', 'OASGN', '1', '', ''],
      ['1/9/2025', 'KO', 'Buy', '100', '$30.00', '($3,000.00)'],
      ['1/10/2025', 'KO', 'BTO', '2', '$1.00', '($200.00)'],
      ['1/11/2025', 'KO', 'OEXP', '2S', '', ''],
    ]);
    assert.deepStrictEqual(held(f), [['KO', 100, 30, '2025-01-09']]);
  });

  it('refuses a trade whose amount contradicts its price', () => {
    assert.deepStrictEqual(left(file([['1/2/2025', 'KO', 'Buy', '20', '$1.00', '($24,690.00)']])), ['KO: unreadable']);
  });

  it('keeps the accounts of older files apart', () => {
    const f = read('r.csv', Buffer.from([`${ROBINHOOD_HEADER},Account Type`, '1/3/2025,,,KO,,Sell,1,$20.00,$20.00,Individual', '1/2/2025,,,KO,,Buy,2,$20.00,($40.00),Individual', '1/2/2025,,,KO,,Buy,3,$21.00,($63.00),Roth IRA'].join('\n')));
    assert.deepStrictEqual(f.holdings.map((h) => [h.account, h.quantity, h.buyPrice]).sort(), [['Individual', 1, 20], ['Roth IRA', 3, 21]]);
  });
});

describe('Coinbase transactions', () => {
  const cell = (s: string): string => `"${s}"`;
  /** Rows as [time, type, asset, quantity, price, total, notes], in the order given. */
  const file = (rows: string[][], currency = 'USD'): ParsedFile =>
    read('coinbase.csv', Buffer.from([COINBASE_HEADER, ...rows.map(([time, type, asset, quantity, price, total, notes = 'x'], i) => [`id${i}`, time, type, asset, quantity, currency, price, '', total, '', notes].map(cell).join(','))].join('\n')));
  const buyEth = ['2025-01-01 10:00:00 UTC', 'Buy', 'ETH', '2', '$3,000.00', '$6,060.00'];

  it('uses totals with fees and the direction of the type, with either order of rows', () => {
    const f = read('coinbase.csv', SAMPLES.coinbase.bytes);
    // $40,200 / 0.5 for the bitcoin that are left, $6,060 / 2 for the ether
    assert.deepStrictEqual(held(f), [['BTC', 0.4, 80400, '2025-01-01'], ['ETH', 2, 3030, '2025-02-02']]);
    assert.deepStrictEqual(left(f), ['Cash and stablecoins: cash']);
    assert.ok(f.holdings.every((h) => h.market === 'CRYPTO'));
    const sale = ['2025-01-01 11:00:00 UTC', 'Advanced Trade Sell', 'ETH', '1', '$3,000.00', '$2,990.00'];
    for (const rows of [[buyEth, sale], [sale, buyEth]]) assert.deepStrictEqual(held(file(rows)), [['ETH', 1, 3030, '2025-01-01']]);
  });

  it('reads the coin a conversion gives, with thousands separators', () => {
    const f = file([
      buyEth,
      ['2025-02-01 10:00:00 UTC', 'Convert', 'ETH', '-0.5', '$3,100.00', '$1,600.00', 'Converted 0.5 ETH to 0.025 BTC'],
      ['2025-02-02 10:00:00 UTC', 'Convert', 'ETH', '0.1', '$3,001.00', '$300.10', 'Converted 0.1 ETH to 1,500.5 DOGE'],
      ['2025-02-03 10:00:00 UTC', 'Convert', 'ETH', '0.4', '$3,000.00', '$1,200.00', 'Converted 0.4 ETH to 1,198.12 USDC'],
    ]);
    // $1,600 / 0.025 = 64,000 and $300.10 / 1,500.5 = 0.2. Of the 2 ETH, 1 is left.
    assert.deepStrictEqual(held(f), [['ETH', 1, 3030, '2025-01-01'], ['BTC', 0.025, 64000, '2025-02-01'], ['DOGE', 1500.5, 0.2, '2025-02-02']]);
    const odd = file([buyEth, ['2025-02-01 10:00:00 UTC', 'Convert', 'ETH', '1', '$3,000.00', '$3,000.00', 'something else']]);
    assert.deepStrictEqual([held(odd), left(odd)], [[['ETH', 1, 3030, '2025-01-01']], ['Convert ETH: unreadable']]);
  });

  it('counts rewards at their price and ignores staking moves', () => {
    const f = file([
      ['2025-01-01 10:00:00 UTC', 'Buy', 'ETH', '1', '$3,000.00', '$3,000.00'],
      ['2025-01-02 10:00:00 UTC', 'Retail Staking Transfer', 'ETH', '-1', '$3,000.00', '$3,000.00'],
      ['2025-01-02 10:00:00 UTC', 'Retail Staking Transfer', 'ETH2', '1', '$3,000.00', '$3,000.00'],
      ['2025-01-03 10:00:00 UTC', 'Staking Income', 'ETH2', '0.5', '$2,000.00', '$1,000.00'],
      ['2025-01-04 10:00:00 UTC', 'Rewards Income', 'SOL', '0.00001', '$150.00', '$0.00'],
      ['2025-01-05 10:00:00 UTC', 'Receive', 'XLM', '10', '$0.10', '$1.00', 'Received 10 XLM from Coinbase Earn'],
    ]);
    // ($3,000 + $1,000) / 1.5. The reward worth less than a cent still has a price.
    assert.deepStrictEqual(held(f), [['ETH', 1.5, 2666.666667, '2025-01-01'], ['SOL', 0.00001, 150, '2025-01-04'], ['XLM', 10, 0.1, '2025-01-05']]);
  });

  it('knows no price for coins that were received, and none in other currencies', () => {
    const f = file([['2025-01-01 10:00:00 UTC', 'Receive', 'BTC', '1', '$90,000.00', '$90,000.00', 'Received from an external account'], buyEth, ['2025-01-02 10:00:00 UTC', 'Send', 'ETH', '-0.5', '$3,000.00', '-$1,500.00']]);
    assert.deepStrictEqual([held(f), left(f)], [[['ETH', 1.5, 3030, '2025-01-01']], ['BTC: transferred']]);
    const euros = file([['2025-01-01 10:00:00 UTC', 'Buy', 'ETH', '2', '€3,000.00', '€6,060.00']], 'EUR');
    assert.deepStrictEqual([held(euros), left(euros)], [[], ['ETH: other-market']]);
  });

  it('skips a coin with an unknown kind of transaction or more sold than bought', () => {
    const f = file([buyEth, ['2025-01-02 10:00:00 UTC', 'Brand New Thing', 'ETH', '1', '$1.00', '$1.00'], ['2025-01-03 10:00:00 UTC', 'Sell', 'SOL', '1', '$1.00', '$1.00']]);
    assert.deepStrictEqual([held(f), left(f)], [[], ['ETH: incomplete-history', 'SOL: incomplete-history']]);
  });

  it('reads the older generations of the file', () => {
    const middle = 'Timestamp,Transaction Type,Asset,Quantity Transacted,Spot Price Currency,Spot Price at Transaction,Subtotal,Total (inclusive of fees),Fees,Notes\n2021-05-01T10:00:00Z,Buy,BTC,0.5,USD,100,50,52,2,Bought\n2021-06-01T10:00:00Z,Sell,BTC,0.25,USD,100,25,24,1,Sold';
    const oldest = 'Timestamp,Transaction Type,Asset,Quantity Transacted,USD Spot Price at Transaction,USD Subtotal,USD Total (inclusive of fees),USD Fees,Notes\n05/01/2021,Buy,BTC,0.5,100,50,52,2,Bought\n06/01/2021,Sell,BTC,0.25,100,25,24,1,Sold';
    for (const text of [middle, oldest]) assert.deepStrictEqual(held(read('c.csv', Buffer.from(text))), [['BTC', 0.25, 104, '2021-05-01']]);
    const pounds = read('c.csv', Buffer.from(oldest.replace(/USD/g, 'GBP')));
    assert.deepStrictEqual([held(pounds), left(pounds)], [[], ['BTC: other-market']]);
  });
});

describe('rows of a history that cannot be read', () => {
  const coins = (...rows: string[][]): ParsedFile =>
    read('coinbase.csv', Buffer.from([COINBASE_HEADER, ...rows.map(([time, type, asset, quantity, price, total, notes = 'x'], i) => [`id${i}`, time, type, asset, quantity, 'USD', price, '', total, '', notes].map((s) => `"${s}"`).join(','))].join('\n')));
  const at = (day: number): string => `2025-01-0${day} 10:00:00 UTC`;
  const btc = [at(1), 'Buy', 'BTC', '1', '$50,000', '$50,000'];
  const robinhood = (...rows: string[]): ParsedFile => read('r.csv', Buffer.from([ROBINHOOD_HEADER, ...rows].join('\n')));
  const UNREAD = 'A trade in this file could not be read, so amounts may be off.';

  it('Coinbase: a coin bought with another coin moves both', () => {
    const file = coins(btc, [at(2), 'Advanced Trade Buy', 'ETH', '10', '$2,500', '$25,000', 'Bought 10 ETH for 0.5 BTC on ETH-BTC at 0.05 BTC/ETH']);
    assert.deepStrictEqual(held(file), [['BTC', 0.5, 50000, '2025-01-01'], ['ETH', 10, 2500, '2025-01-02']]);
  });

  it('Coinbase: a coin sold for another coin moves both', () => {
    const file = coins([at(1), 'Buy', 'ETH', '10', '$2,500', '$25,000'], [at(2), 'Advanced Trade Sell', 'ETH', '-10', '$2,500', '$25,000', 'Sold 10 ETH for 0.5 BTC on ETH-BTC at 0.05 BTC/ETH']);
    assert.deepStrictEqual(held(file), [['BTC', 0.5, 50000, '2025-01-02']]);
  });

  it('Coinbase: a trade for another coin that cannot be read leaves out both', () => {
    for (const notes of ['Bought 10 ETH for 0,5 BTC on ETH-BTC', 'Something else on ETH-BTC']) {
      const file = coins(btc, [at(2), 'Advanced Trade Buy', 'ETH', '10', '$2,500', '$25,000', notes]);
      assert.deepStrictEqual([held(file), left(file).sort()], [[], ['BTC: unreadable', 'ETH: unreadable']], notes);
    }
    const stable = coins([at(2), 'Advanced Trade Buy', 'ETH', '1', '$2,500', '$2,500', 'Bought 1 ETH for 2500 USDC on ETH-USDC at 2500 USDC/ETH']);
    assert.deepStrictEqual([held(stable), left(stable)], [[['ETH', 1, 2500, '2025-01-02']], []]);
  });

  it('Coinbase: an unreadable conversion leaves out the coin received too', () => {
    const quantity = coins(btc, [at(2), 'Convert', 'USDC', '1.000,5', '$1', '$1,000', 'Converted 1,000.5 USDC to 0.02 BTC']);
    assert.deepStrictEqual([held(quantity), left(quantity)], [[], ['Cash and stablecoins: cash', 'BTC: unreadable']]);
    const date = coins(btc, [at(1), 'Buy', 'SOL', '10', '$100', '$1,000'], ['??', 'Convert', 'SOL', '10', '$100', '$1,000', 'Converted 10 SOL to 0.02 BTC']);
    assert.deepStrictEqual([held(date), left(date).sort()], [[], ['BTC: unreadable', 'SOL: unreadable']]);
    const received = coins(btc, [at(2), 'Convert', 'USDC', '1000', '$1', '$1,000', 'Converted 1000 USDC to 0,02 BTC']);
    assert.deepStrictEqual(held(received), []);
  });

  it('Coinbase: says so when not even the coin received is known', () => {
    const file = coins(btc, [at(2), 'Convert', 'USDC', '1000', '$1', '$1,000', 'converted']);
    assert.deepStrictEqual(held(file), [['BTC', 1, 50000, '2025-01-01']]);
    assert.ok(file.notes.includes('A conversion in this file could not be read, so amounts may be off.'), file.notes.join());
  });

  it('Coinbase: a conversion whose total contradicts its price is not used', () => {
    const file = coins([at(1), 'Buy', 'ETH', '10', '$2,500', '$25,000'], [at(2), 'Convert', 'ETH', '1', '$2,500', '$25', 'Converted 1 ETH to 0.05 BTC']);
    assert.deepStrictEqual([held(file), left(file).sort()], [[], ['BTC: unreadable', 'ETH: unreadable']]);
  });

  it('Coinbase: allows a fee on a small purchase, but not five dollars on one', () => {
    assert.deepStrictEqual(left(coins([at(1), 'Buy', 'XLM', '10', '$0.10', '$5.90'])), ['XLM: unreadable']);
    assert.deepStrictEqual(held(coins([at(1), 'Buy', 'XLM', '10', '$0.10', '$1.99'])), [['XLM', 10, 0.199, '2025-01-01']]);
  });

  it('Robinhood: a split or transfer without a symbol, and a row without a code, do not vanish', () => {
    const buy = '1/1/2025,1/1/2025,1/1/2025,NVDA,x,Buy,10,$100.00,($1000.00)';
    for (const [row, label] of [['2/1/2025,,,,NVDA split,SPL,90,,', 'NVDA split'], ['2/1/2025,,,nvda 1,x,ACATI,90,,', 'nvda 1'], ['2/1/2025,,,,Moved,ZZZZ,90,,', 'Moved'], ['2/1/2025,,,,Moved,,90,$1,$90', 'Moved']]) {
      const file = robinhood(row, buy);
      assert.deepStrictEqual([held(file), left(file)], [[['NVDA', 10, 100, '2025-01-01']], [`${label}: unreadable`]], row);
      assert.ok(file.notes.includes(UNREAD), row);
    }
    const known = robinhood('2/1/2025,,,NVDA,x,,90,$1,$90', buy);
    assert.deepStrictEqual([held(known), left(known)], [[], ['NVDA: unreadable']]);
    assert.ok(known.notes.includes(UNREAD));
  });

  it('Robinhood: warns when a reverse split paid a fraction out in cash', () => {
    const rows = ['2/2/2025,,,XX,x,CIL,,,$5.00', '2/1/2025,,,XX,x,SPR,1,,', '2/1/2025,,,XX,x,SPR,15S,,', '1/1/2025,,,XX,x,Buy,15,$1.00,($15.00)'];
    const file = robinhood(...rows);
    assert.deepStrictEqual(held(file), [['XX', 1, 15, '2025-01-01']]);
    assert.ok(file.notes.includes('XX: a split paid out a fraction of a share in cash, so the purchase price may be a little high. Check it.'), file.notes.join());
    assert.strictEqual(robinhood(...rows.slice(1)).notes.length, 2, 'no cash, no warning');
  });
});

describe('the limits of a history', () => {
  const coins = (rows: string[][], currency = 'USD'): ParsedFile =>
    read('coinbase.csv', Buffer.from([COINBASE_HEADER, ...rows.map(([time, type, asset, quantity, price, total, notes = 'x'], i) => [`id${i}`, time, type, asset, quantity, currency, price, '', total, '', notes].map((s) => `"${s}"`).join(','))].join('\n')));
  const at = (day: number): string => `2025-01-0${day} 10:00:00 UTC`;
  const eth = [at(1), 'Buy', 'ETH', '2', '$3,000', '$6,000'];
  const robinhood = (...rows: string[]): ParsedFile => read('r.csv', Buffer.from([ROBINHOOD_HEADER, ...rows].join('\n')));

  it('allows only rounding when more is sold than bought, or a reverse split takes other shares than are held', () => {
    for (const [sold, result] of [[10.0000005, undefined], [10.001, { skip: 'incomplete-history' }]] as const) {
      const h = new PositionHistory();
      h.buy(10, 100);
      h.sell(sold);
      assert.deepStrictEqual(h.result(), result, String(sold));
    }
    for (const [removed, skipped] of [[10.00005, false], [10.5, true], [9.5, true]] as const) {
      const h = new PositionHistory();
      h.buy(10, 100);
      h.exchange(removed, 1);
      assert.strictEqual('skip' in h.result()!, skipped, String(removed));
    }
  });

  it('Coinbase: takes back a reward that was taken back', () => {
    assert.deepStrictEqual(held(coins([eth, [at(2), 'Staking Income', 'ETH', '0.5', '$3,000', '$1,500'], [at(3), 'Staking Income', 'ETH', '-0.5', '$3,000', '-$1,500']])), [['ETH', 2, 3000, '2025-01-01']]);
  });

  it('Coinbase: an asset migration takes the old coin away and brings the new one without a price', () => {
    const file = coins([eth, [at(2), 'Asset Migration', 'ETH', '-2', '$3,000', '$6,000'], [at(2), 'Asset Migration', 'SOL', '5', '$100', '$500']]);
    assert.deepStrictEqual([held(file), left(file)], [[], ['SOL: transferred']]);
  });

  it('Coinbase: a conversion into the same coin changes nothing', () => {
    assert.deepStrictEqual(held(coins([eth, [at(2), 'Convert', 'ETH', '1', '$4,000', '$4,000', 'Converted 1 ETH to 1 ETH2']])), [['ETH', 2, 3000, '2025-01-01']]);
  });

  it('Coinbase: a row with a quantity and no type does not vanish', () => {
    const file = coins([eth, [at(2), '', 'ETH', '-2', '$3,000', '$6,000']]);
    assert.deepStrictEqual([held(file), left(file)], [[], ['ETH: incomplete-history']]);
    assert.deepStrictEqual(held(coins([eth, [at(2), '', '', '', '', '']])), [['ETH', 2, 3000, '2025-01-01']]);
  });

  it('Coinbase: does not need the amount of dollars that a conversion gave', () => {
    assert.deepStrictEqual(held(coins([eth, [at(2), 'Convert', 'ETH', '1', '$3,000', '$3,000', 'Converted 1 ETH to 3,0 USDC']])), [['ETH', 1, 3000, '2025-01-01']]);
  });

  it('Coinbase: a row that does not say its currency has no price', () => {
    assert.deepStrictEqual(left(coins([eth], '')), ['ETH: no-price']);
  });

  it('Coinbase: reads times with AM and PM', () => {
    const row = (time: string, type: string): string[] => [time, type, 'ETH', '1', '$3,000', '$3,000'];
    // Bought before noon, sold after: in this order in the file, newest first.
    const file = coins([row('1/2/2025 1:00 PM', 'Sell'), row('1/2/2025 11:00 AM', 'Buy'), row('1/2/2025 12:30 AM', 'Buy'), row('1/1/2025 9:00 AM', 'Buy')]);
    assert.deepStrictEqual(held(file), [['ETH', 2, 3000, '2025-01-02']]);
  });

  it('Coinbase: knows its own names for some coins, and has no price for others', () => {
    const buy = (asset: string): string[] => [at(1), 'Buy', asset, '10', '$1', '$10'];
    const file = coins(['JUPITER', 'LIGHTER', 'MANTLE', 'JUP', 'LIT', 'NEX'].map(buy));
    assert.deepStrictEqual(file.holdings.map((h) => h.symbol), ['JUP', 'LIT', 'MNT']);
    assert.deepStrictEqual(left(file), ['JUP: other-market', 'LIT: other-market', 'NEX: other-market']);
    assert.deepStrictEqual(left(coins([eth, buy('JUP'), [at(2), 'Sell', 'JUP', '10', '$1', '$10']])), [], 'sold again: nothing to say');
  });

  it('Robinhood: a quantity with a minus is shares that leave', () => {
    const file = robinhood('1/3/2025,,,KO,x,ACATI,-4,,', '1/2/2025,,,KO,x,Buy,10,$20.00,($200.00)');
    assert.deepStrictEqual(held(file), [['KO', 6, 20, '2025-01-02']]);
  });

  it('Robinhood: lists a trade without a symbol', () => {
    const file = robinhood('1/2/2025,,,,INVENTED CORP,Buy,10,$20.00,($200.00)');
    assert.deepStrictEqual(left(file), ['INVENTED CORP: unreadable']);
    assert.strictEqual(file.notes.length, 3);
  });
});

describe('the corners of a history', () => {
  const lines = (header: string, ...rows: string[]): ParsedFile => read('x.csv', Buffer.from([header, ...rows].join('\n')));

  it('holds nothing after a reverse split that leaves nothing', () => {
    const h = new PositionHistory();
    h.buy(10, 100);
    h.exchange(10, 0);
    assert.strictEqual(h.result(), undefined);
  });

  it('counts what is left of shares without a price as they are after the splits', () => {
    const h = new PositionHistory();
    h.buy(10, 'transferred');
    h.buy(10, 100, 'd2');
    h.sell(9.999);
    h.exchange(10.001, 0.0010001); // the 0.001 unknown shares are a ten millionth of a share now
    assert.ok(!('skip' in h.result()!));
  });

  it('Robinhood: allows only rounding between a price and an amount', () => {
    assert.deepStrictEqual(left(lines(ROBINHOOD_HEADER, '1/2/2025,,,KO,x,Buy,100,$10.00,"($1,050.00)"')), ['KO: unreadable']);
  });

  it('Coinbase: turns a newest first file round before it sorts by time', () => {
    const row = (time: string, type: string, quantity: string): string => `i,${time},${type},ETH,${quantity},USD,$100,,$${Number(quantity) * 100},,`;
    const file = lines(COINBASE_HEADER, row('2025-01-02 10:00:00 UTC', 'Sell', '2'), row('2025-01-02 10:00:00 UTC', 'Buy', '2'), row('2025-01-01 10:00:00 UTC', 'Buy', '1'));
    assert.deepStrictEqual(held(file), [['ETH', 1, 100, '2025-01-02']]);
  });
});

describe('what a history must still say', () => {
  const coins = (rows: string[][], currency = 'USD'): ParsedFile =>
    read('coinbase.csv', Buffer.from([COINBASE_HEADER, ...rows.map(([time, type, asset, quantity, price, total, notes = 'x'], i) => [`id${i}`, time, type, asset, quantity, currency, price, '', total, '', notes].map((s) => `"${s}"`).join(','))].join('\n')));
  const at = (day: number): string => `2025-01-0${day} 10:00:00 UTC`;
  const btc = [at(1), 'Buy', 'BTC', '1', '$50,000', '$50,000'];
  const robinhood = (...rows: string[]): ParsedFile => read('r.csv', Buffer.from([ROBINHOOD_HEADER, ...rows].join('\n')));

  it('Coinbase: takes the coin that pays off also when it is the price currency', () => {
    for (const notes of ['Bought 10 ETH for 0.5 BTC on ETH-BTC at 0.05 BTC/ETH', 'Bought 10 ETH for 0.5 BTC']) {
      const file = read('c.csv', Buffer.from([COINBASE_HEADER, `a,${at(1)},Buy,BTC,1,USD,$50000,,$50000,,x`, `b,${at(2)},Advanced Trade Buy,ETH,10,BTC,0.05,,0.5,,${notes}`].join('\n')));
      assert.deepStrictEqual(held(file), [['BTC', 0.5, 50000, '2025-01-01']], notes);
      assert.deepStrictEqual(left(file), ['ETH: other-market'], notes);
    }
    // Which other coin, or how much of it, the file does not say: neither is known.
    const silent = read('c.csv', Buffer.from([COINBASE_HEADER, `a,${at(1)},Buy,BTC,1,USD,$50000,,$50000,,x`, `b,${at(2)},Buy,ETH,10,BTC,0.05,,0.5,,x`].join('\n')));
    assert.deepStrictEqual([held(silent), left(silent).sort()], [[], ['BTC: unreadable', 'ETH: unreadable']]);
  });

  it('Coinbase: says when a row without a coin could not be read', () => {
    for (const type of ['Sell', 'Send', 'Convert']) {
      const file = coins([btc, [at(2), type, '', '0.5', '$1', '$1']]);
      assert.ok(file.notes.includes('A transaction in this file could not be read, so amounts may be off.'), type);
    }
  });

  it('Robinhood: does not take a split without a number of shares for money', () => {
    for (const code of ['SPL', 'SPR']) {
      const file = robinhood(`1/3/2025,,,KO,x,${code},,,$5.00`, '1/2/2025,,,KO,x,Buy,10,$10.00,($100.00)');
      assert.deepStrictEqual([held(file), left(file)], [[], ['KO: unreadable']], code);
      assert.ok(file.notes.includes('A trade in this file could not be read, so amounts may be off.'), code);
    }
    const blank = robinhood('1/3/2025,,,KO,x,SPL,,,', '1/2/2025,,,KO,x,Buy,10,$10.00,($100.00)');
    assert.deepStrictEqual(left(blank), ['KO: unreadable']);
    assert.deepStrictEqual(held(robinhood('1/3/2025,,,KO,x,CIL,,,$5.00', '1/2/2025,,,KO,x,Buy,10,$10.00,($100.00)')), [['KO', 10, 10, '2025-01-02']]);
  });
});

describe('corners of a Coinbase history', () => {
  const coins = (...rows: string[]): ParsedFile => read('c.csv', Buffer.from([COINBASE_HEADER, ...rows].join('\n')));

  it('does not believe a conversion to an unknown coin whose own numbers disagree', () => {
    const file = coins('a,2025-01-01 10:00:00 UTC,Buy,ETH,2,USD,$3000,,$6000,,x', 'b,2025-01-02 10:00:00 UTC,Convert,ETH,1,USD,$3000,,$9000,,Converted 1 ETH to something');
    assert.deepStrictEqual([held(file), left(file).includes('ETH: unreadable')], [[], true]);
  });

  it('sorts a day by the time also when it is written with AM and PM', () => {
    const file = coins('a,2025-01-01 12:30:00 AM,Buy,ETH,1,USD,$100,,$100,,x', 'b,2025-01-01 1:00:00 PM,Sell,ETH,1,USD,$100,,$100,,x', 'c,2025-01-01 12:00:00 PM,Buy,ETH,1,USD,$200,,$200,,x', 'd,2025-01-02 9:00:00 AM,Buy,ETH,1,USD,$300,,$300,,x');
    assert.deepStrictEqual(held(file), [['ETH', 2, 250, '2025-01-01']]);
  });
});
