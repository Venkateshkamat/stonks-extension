import * as assert from 'assert';
import { guessColumns } from '../../src/import/columns';
import { ImportFileError } from '../../src/import/fileError';
import { applyColumns, interpretSheets } from '../../src/import/interpret';
import { readImportFile } from '../../src/import/readFile';
import { ColumnMapping, ParsedFile, Sheet } from '../../src/import/types';
import { OTHER_FILES, SAMPLES } from '../importSamples';

const sheet = (...rows: string[]): Sheet[] => readImportFile('x.csv', Buffer.from(rows.join('\n')));
const apply = (sheets: Sheet[], change: Partial<ColumnMapping> = {}): ParsedFile => applyColumns(sheets, { ...guessColumns(sheets), ...change });
const held = (file: ParsedFile): unknown[] => file.holdings.map((h) => [h.symbol || h.isin, h.market, h.quantity, h.buyPrice, h.buyDate]);
const left = (file: ParsedFile): string[] => file.skipped.map((s) => `${s.label}: ${s.reason}`);

describe('guessing columns', () => {
  it('finds the columns of an unknown file', () => {
    const { bytes, fileName } = OTHER_FILES.generic;
    assert.deepStrictEqual(guessColumns(readImportFile(fileName, bytes), fileName), { sheet: 0, headerRow: 0, market: 'US', broker: 'Other', symbol: 0, quantity: 1, price: 2, date: 3 });
  });

  it('knows many names for the price paid', () => {
    for (const title of ['Average Cost', 'Avg. Price', 'avg_cost', 'Average Cost Basis', 'Buy Price', 'Purchase Price ($)', 'Cost/Share', 'Unit Cost', 'Price Paid $', 'Avg Buy Price (INR)', 'CostBasisPrice']) {
      const g = guessColumns(sheet(`Symbol,Quantity,${title}`, 'A,1,2'));
      assert.deepStrictEqual([g.price, g.totalCost], [2, undefined], title);
    }
    for (const title of ['Cost Basis', 'Total Cost', 'Invested Value', 'Buy Value', 'Cost Basis Total', 'Value At Cost']) {
      const g = guessColumns(sheet(`Symbol,Quantity,${title}`, 'A,1,2'));
      assert.deepStrictEqual([g.price, g.totalCost], [undefined, 2], title);
    }
  });

  it('never takes a market price, or a title that could mean one, for the price paid', () => {
    for (const title of ['LTP', 'Last Price', 'Price', 'Close', 'Closing Price', 'Current Price', 'Current Value', 'Market Value', 'Rate', 'Share Price', 'Mark Price', 'Previous Close', 'Value', 'Diluted Cost', 'Cost', 'Open Price', 'Average Volume']) {
      const g = guessColumns(sheet(`Symbol,Quantity,${title}`, 'A,1,2'));
      assert.deepStrictEqual([g.price, g.totalCost], [undefined, undefined], title);
    }
  });

  it('skips the lines above the table and looks at every sheet', () => {
    const sheets: Sheet[] = [{ name: 'Info', rows: [['Name', 'Someone']] }, { name: 'Data', rows: [['Report', 'x'], ['Symbol', 'Qty', 'Avg cost'], ['A', '1', '2']] }];
    const g = guessColumns(sheets);
    assert.deepStrictEqual([g.sheet, g.headerRow, g.symbol, g.quantity, g.price], [1, 1, 0, 1, 2]);
  });

  it('guesses the market', () => {
    const market = (...rows: string[]): string => guessColumns(sheet(...rows)).market;
    assert.strictEqual(market('Symbol,Qty,Avg cost', 'RELIANCE.NS,1,2'), 'NSE');
    assert.strictEqual(market('Symbol,Qty,Avg cost', 'RELIANCE.BO,1,2'), 'BSE');
    assert.strictEqual(market('Name,ISIN,Qty,Avg cost', 'x,INE009A01021,1,2'), 'NSE');
    assert.strictEqual(market('Symbol,Qty,Avg cost', 'RELIANCE,1,₹2'), 'NSE');
    assert.strictEqual(market('Symbol,Qty,Avg cost', 'BTC-USD,1,2'), 'CRYPTO');
    assert.strictEqual(market('Coin,Qty,Avg cost', 'BTC,1,$2'), 'CRYPTO');
    assert.strictEqual(market('Symbol,Exchange,Qty,Avg cost', 'ITC,BSE,1,2'), 'BSE');
    assert.strictEqual(market('Symbol,Qty,Avg cost', 'AAPL,1,2'), 'US');
  });

  it('names the broker only when the file name is clear, and never with digits', () => {
    const broker = (name: string): string => guessColumns([], name).broker;
    assert.strictEqual(broker('Webull_200098761.csv'), 'Webull');
    assert.strictEqual(broker('fidelity_200098761.csv'), 'Fidelity');
    assert.strictEqual(broker('Portfolio_Positions_Jan-15-2026.csv'), 'Other', 'any broker can call a file that');
    assert.strictEqual(broker('kotak holdings.xlsx'), 'Kotak Securities');
    for (const name of ['200098761.csv', 'holdings.csv', 'rally.csv', 'U0098761 positions.csv', '']) assert.strictEqual(broker(name), 'Other', name);
  });

  it("leaves ICICI's own stock codes alone", () => {
    const g = guessColumns(sheet('Stock Symbol,Company Name,ISIN Code,Qty,Something', 'HDFC,x,INE040A01034,1,2'));
    assert.deepStrictEqual([g.symbol, g.isin], [undefined, 2]);
  });
});

describe('importing with matched columns', () => {
  it('reads the generic file and leaves foreign listings, cash and totals out', () => {
    const file = apply(readImportFile('x.csv', OTHER_FILES.generic.bytes));
    assert.deepStrictEqual(held(file), [['SHOP', 'US', 10, 55, '2022-03-15']]);
    assert.deepStrictEqual(left(file), ['ASML.AS: other-market', '7203.T: other-market', 'CASH: cash']);
    assert.strictEqual(file.broker, 'Other');
  });

  it('keeps every row as a holding of its own', () => {
    const file = apply(sheet('Symbol,Qty,Avg cost,Purchase date', 'NVDA,1,10,2024-01-02', 'NVDA,2,20,2025-01-02'));
    assert.deepStrictEqual(held(file), [['NVDA', 'US', 1, 10, '2024-01-02'], ['NVDA', 'US', 2, 20, '2025-01-02']]);
  });

  it('divides a total cost by the quantity', () => {
    assert.deepStrictEqual(held(apply(sheet('Symbol,Qty,Total cost', 'NVDA,4,"$1,000.00"'))), [['NVDA', 'US', 4, 250, undefined]]);
  });

  it('refuses shifted rows and prices that contradict the total', () => {
    const file = apply(sheet('Symbol,Qty,Buy price,Buy value', 'NVDA,20,$1,234.50,$24,690.00', 'AMD,20,1,24690', 'KO,2,50,100,,', 'PEP,3,100,310'));
    assert.deepStrictEqual(held(file), [['KO', 'US', 2, 50, undefined], ['PEP', 'US', 3, 100, undefined]]);
    assert.deepStrictEqual(left(file), ['NVDA: unreadable', 'AMD: unreadable']);
  });

  it('lets the exchange in a symbol decide the market', () => {
    const file = apply(sheet('Symbol,Qty,Avg cost', 'RELIANCE.NS,1,2', 'ITC.BO,1,2', 'BTC-USD,1,2', 'NSE:INFY,1,2', 'US.IBM,1,2', 'aapl,1,2', 'BRK-B,1,2'), { market: 'US' });
    assert.deepStrictEqual(file.holdings.map((h) => [h.symbol, h.market]), [['RELIANCE', 'NSE'], ['ITC', 'BSE'], ['BTC', 'CRYPTO'], ['INFY', 'NSE'], ['IBM', 'US'], ['AAPL', 'US'], ['BRK.B', 'US']]);
  });

  it('lists what is not a holding it can use', () => {
    const file = apply(sheet('Symbol,Qty,Avg cost', 'Apple Inc,1,2', 'AAPL250620C240,1,2', '912797XY1,1,2', 'NVDA,-1,2', 'NVDA,x,2', 'NVDA,1,--', 'NVDA,0,2', 'VMFXX,100,1', ',,5', 'Grand Total,,99'));
    assert.deepStrictEqual(held(file), []);
    assert.deepStrictEqual(left(file), ['Apple Inc: unreadable', 'AAPL250620C240: option', '…7971: bond', 'NVDA: short', 'NVDA: unreadable', 'NVDA: no-price', 'VMFXX: cash']);
  });

  it('does not take prices in another currency', () => {
    const file = apply(sheet('Symbol,Qty,Avg cost,Currency', 'NVDA,1,2,USD', 'NVDA,1,2,EUR', 'ITC,1,2,INR'), { market: 'US' });
    assert.deepStrictEqual([held(file), left(file)], [[['NVDA', 'US', 1, 2, undefined]], ['NVDA: other-market', 'ITC: other-market']]);
  });

  it('uses an ISIN when there is no symbol, and BSE numbers only on Indian exchanges', () => {
    const file = apply(sheet('Symbol,ISIN,Qty,Avg cost', ',INE009A01021,1,2', '500325,,1,2', '200098,,1,2'), { market: 'BSE' });
    assert.deepStrictEqual(file.holdings.map((h) => [h.symbol, h.isin]), [['', 'INE009A01021'], ['500325', undefined]]);
    assert.deepStrictEqual(left(file), ['…0098: unreadable']);
  });

  it('works out the order of day and month from the whole column', () => {
    const days = (market: ColumnMapping['market'], ...dates: string[]): unknown[] => apply(sheet('Symbol,Qty,Avg cost,Date', ...dates.map((d) => `ABC,1,2,${d}`)), { market }).holdings.map((h) => h.buyDate);
    assert.deepStrictEqual(days('US', '02/03/2025'), ['2025-02-03']);
    assert.deepStrictEqual(days('US', '02/03/2025', '25/03/2025'), ['2025-03-02', '2025-03-25']);
    assert.deepStrictEqual(days('NSE', '02-03-2025'), ['2025-03-02']);
    assert.deepStrictEqual(days('NSE', '02/03/2025', '03/25/2025'), ['2025-02-03', '2025-03-25']);
    assert.deepStrictEqual(days('US', 'unknown', '2999-01-01', '1901-01-01'), [undefined, undefined, undefined], 'the holding stays without a date');
  });

  it('labels accounts without their numbers', () => {
    const rows = sheet('Account number,Symbol,Qty,Avg cost', 'X00098761,NVDA,1,2', '200098762,NVDA,1,2');
    assert.deepStrictEqual(apply(rows).holdings.map((h) => h.account), ['…8761', '…8762']);
  });

  it('cleans the broker name it is given', () => {
    const rows = sheet('Symbol,Qty,Avg cost', 'NVDA,1,2');
    assert.strictEqual(apply(rows, { broker: '  My  broker 200098761 ' }).broker, 'My broker …8761');
    assert.strictEqual(apply(rows, { broker: ' ' }).broker, 'Other');
  });

  it('asks for the columns it needs, and refuses too many holdings', () => {
    const rows = sheet('Symbol,Qty,Avg cost', 'NVDA,1,2');
    for (const missing of ['symbol', 'quantity', 'price'] as const) assert.throws(() => apply(rows, { [missing]: undefined }), ImportFileError, missing);
    assert.throws(() => apply(rows, { sheet: 7 }), ImportFileError);
    const many = [{ name: 'x', rows: [['Symbol', 'Qty', 'Avg cost'], ...Array.from({ length: 200_000 }, () => ['NVDA', '1', '2'])] }];
    // Each row counts here: a file can list every purchase of a stock.
    assert.throws(() => apply(many), /This file has 200,000 rows with holdings, and at most 500 can be imported at once\. Split it into smaller files\.$/);
  });

  it('gives a recognised file the same holdings when its columns are matched by hand', () => {
    const { bytes, fileName } = SAMPLES.m1;
    assert.deepStrictEqual(held(apply(readImportFile(fileName, bytes))), [['VOO', 'US', 2.5, 400, undefined], ['SCHD', 'US', 40, 25.125, undefined]]);
  });
});

describe('prices in another currency than the market', () => {
  const skippedAll = (file: ParsedFile): void => {
    assert.deepStrictEqual([held(file), file.skipped.map((s) => s.reason)], [[], file.skipped.map(() => 'other-market')]);
    assert.ok(file.skipped.length > 0);
  };

  it('never turns rupees into dollars, also not for coins', () => {
    const coins = sheet('Coin,Quantity,Avg Buy Price (INR),Current Value', 'BTC,0.01,"₹50,00,000",1');
    const file = apply(coins, { broker: 'CoinDCX' });
    skippedAll(file);
    assert.match(file.notes.join(' '), /rupees/);
    for (const rows of [
      sheet('Coin,Qty,Avg cost', 'ETH,1,"₹2,50,000"'),
      sheet('Coin,Qty,Avg cost', 'ETH,1,Rs. 250000'),
      sheet('Coin,Qty,Avg cost (₹)', 'ETH,1,250000'),
      sheet('Coin,Qty,Total cost (Rs)', 'ETH,1,250000'),
      sheet('Coin,Qty,Avg cost,Current value (INR)', 'ETH,1,250000,300000'),
    ]) {
      skippedAll(apply(rows, { market: 'CRYPTO' }));
      skippedAll(apply(rows, { market: 'US' }));
    }
    for (const broker of ['CoinDCX', 'CoinSwitch']) skippedAll(apply(sheet('Coin,Qty,Avg cost', 'ETH,1,250000'), { broker }));
    assert.deepStrictEqual(held(apply(sheet('Coin,Qty,Avg cost (USDT)', 'ETH,1,2500'), { broker: 'CoinDCX', price: 2 })), [['ETH', 'CRYPTO', 1, 2500, undefined]]);
  });

  it('nor dollars into rupees, or any other currency into either', () => {
    skippedAll(apply(sheet('Symbol,Qty,Average Cost', 'RELIANCE,2,$18'), { market: 'NSE' }));
    skippedAll(apply(sheet('Symbol,Qty,Avg cost (INR)', 'AAPL,2,18000'), { market: 'US' }));
    skippedAll(apply(sheet('Symbol,Qty,Price Paid $', 'INFY,2,18'), { market: 'NSE' }));
    skippedAll(apply(sheet('Symbol,Qty,Avg cost (EUR)', 'SAP,2,18'), { market: 'US', price: 2 }));
    skippedAll(apply(sheet('Symbol,Qty,Avg cost (C$)', 'SHOP,2,18'), { market: 'US', price: 2 }));
    assert.deepStrictEqual(held(apply(sheet('Symbol,Qty,Avg cost (US$)', 'AAPL,2,18'), { market: 'US', price: 2 })), [['AAPL', 'US', 2, 18, undefined]]);
  });

  it('takes a sign stuck to a word for no other currency, and a column such as RS Rating for no rupees', () => {
    assert.deepStrictEqual(held(apply(sheet('Symbol,Qty,Cost$', 'AAPL,2,18'), { market: 'US', price: 2 })).length, 1);
    assert.deepStrictEqual(held(apply(sheet('Symbol,Qty,Avg cost,RS Rating', 'RS,2,300,95'))).length, 1);
    skippedAll(apply(sheet('Symbol,Qty,Avg cost,Value in Rs', 'ETH,1,250000,300000'), { market: 'CRYPTO' }));
  });

  it('checks each row against its own market, and says nothing when some rows fit', () => {
    const file = apply(sheet('Symbol,Exchange,Quantity,Avg Buy Price (INR)', 'AAPL,NASDAQ,2,"₹18,000"', 'INFY,NSE,2,"₹1,500"'), { market: 'US' });
    assert.deepStrictEqual([held(file), left(file)], [[['INFY', 'NSE', 2, 1500, undefined]], ['AAPL: other-market']]);
    assert.deepStrictEqual(file.notes, []);
  });
});

describe('the exchange of a row', () => {
  it('says more than the market chosen for the file', () => {
    const file = apply(sheet('Symbol,Exchange,Quantity,Avg Price', 'AAPL,NASDAQ,1,1', 'IBM,NYSE,1,1', 'GLD,NYSE ARCA,1,1', 'XX,AMEX,1,1', 'INFY,NSE,1,1', 'ITC,BSE,1,1', 'VOD,LSE,1,1', 'SHOP,TSX,1,1', 'KO,,1,1'), { market: 'US' });
    assert.deepStrictEqual(file.holdings.map((h) => [h.symbol, h.market]), [['AAPL', 'US'], ['IBM', 'US'], ['GLD', 'US'], ['XX', 'US'], ['INFY', 'NSE'], ['ITC', 'BSE'], ['KO', 'US']]);
    assert.deepStrictEqual(left(file), ['VOD: other-market', 'SHOP: other-market']);
    const long = apply(sheet('Symbol,Exchange,Qty,Avg cost', 'A,National Stock Exchange of India,1,1', 'B,Bombay Stock Exchange,1,1', 'C,New York Stock Exchange,1,1', 'D,NSE_EQ,1,1'));
    assert.deepStrictEqual(long.holdings.map((h) => h.market), ['NSE', 'BSE', 'US', 'NSE']);
  });

  it('is not one for coins, and a symbol that says otherwise is not guessed at', () => {
    assert.deepStrictEqual(held(apply(sheet('Coin,Exchange,Qty,Avg cost', 'BTC,Binance,1,2'), { market: 'CRYPTO' })), [['BTC', 'CRYPTO', 1, 2, undefined]]);
    assert.deepStrictEqual(left(apply(sheet('Symbol,Exchange,Qty,Avg cost', 'INFY.NS,NYSE,1,2'))), ['INFY.NS: unreadable']);
  });
});

describe('matched columns: the edges of a table', () => {
  it('drops a total in the first cell, and the titles where they come again', () => {
    const file = apply(sheet('Account,Symbol,Qty,Avg cost', 'A,NVDA,1,2', 'Total,,1,2', 'Account,Symbol,Qty,Avg cost', 'B,AMD,1,2'));
    assert.deepStrictEqual([held(file).length, left(file)], [2, []]);
    const byIsin = apply(sheet('ISIN,Qty,Avg cost', 'INE009A01021,1,2', 'ISIN,Qty,Avg cost'));
    assert.deepStrictEqual([held(byIsin).length, left(byIsin)], [1, []]);
  });

  it('leaves out listings of other countries', () => {
    assert.deepStrictEqual(left(apply(sheet('Symbol,Qty,Avg cost', 'ASML.AS,1,2', 'VOD.L,1,2'), { market: 'US' })), ['ASML.AS: other-market', 'VOD.L: other-market']);
  });

  it('keeps the first holding of a file without titles', () => {
    const rows = sheet('AAPL,10,150', 'MSFT,5,200');
    const guess = guessColumns(rows);
    assert.strictEqual(guess.headerRow, -1);
    assert.deepStrictEqual(held(applyColumns(rows, { ...guess, symbol: 0, quantity: 1, price: 2 })).length, 2);
    const shifted = sheet('AAPL,10,150', 'MSFT,5,200', 'AMD,20,$1,234.50');
    assert.deepStrictEqual(left(applyColumns(shifted, { ...guessColumns(shifted), symbol: 0, quantity: 1, price: 2 })), ['AMD: unreadable']);
    assert.strictEqual(guessColumns(sheet('Alpha,Beta,Gamma', 'AAPL,10,150')).headerRow, 0, 'unknown titles are still titles');
  });

  it('allows a note after a column of numbers, but not a number', () => {
    const file = apply(sheet('Symbol,Qty,Avg cost', 'AAPL,10,150,long term', 'MSFT,5,200', 'AMD,20,$1,234.50', 'KO,1,2,--'));
    assert.deepStrictEqual(file.holdings.map((h) => h.symbol), ['AAPL', 'MSFT']);
    assert.deepStrictEqual(left(file), ['AMD: unreadable', 'KO: unreadable']);
  });

  it('does not allow words after a column of words, where a shift pushes one out', () => {
    const file = apply(sheet('Symbol,Qty,Avg cost,Type', 'AAPL,10,$1,234.50,Cash', 'MSFT,5,200,Margin'));
    assert.deepStrictEqual([file.holdings.map((h) => h.symbol), left(file)], [['MSFT'], ['AAPL: unreadable']]);
  });

  it('takes the pieces of a split amount for numbers, also with half a bracket', () => {
    const file = apply(sheet('Symbol,Qty,Avg cost,Gain', 'AAPL,10,150,($1,200.00)', 'MSFT,5,200,($20.00)', 'KO,1,2,(3.00)'));
    assert.deepStrictEqual([file.holdings.map((h) => h.symbol), left(file)], [['MSFT', 'KO'], ['AAPL: unreadable']]);
  });

  it('can use a column without a title', () => {
    const file = apply(sheet('Symbol,Qty', 'AAPL,10,150', 'MSFT,5,200'), { price: 2 });
    assert.deepStrictEqual(held(file).length, 2);
  });
});

describe('purchase dates that cannot be used', () => {
  const two = 'purchase dates could not be used, so these holdings are imported without one.';
  const one = '1 purchase date could not be used, so that holding is imported without one.';

  it('keeps the holding, and says how many dates were left out', () => {
    const file = apply(sheet('Symbol,Qty,Avg cost,Date', 'A,1,2,1969-12-31', 'B,1,2,2999-01-01', 'C,1,2,soon', 'D,1,2,2024-01-02', 'E,1,2,', 'F,1,2,--'));
    assert.deepStrictEqual([file.holdings.length, file.holdings.filter((h) => h.buyDate).length], [6, 1]);
    assert.deepStrictEqual(file.notes, [`3 ${two}`]);
    assert.deepStrictEqual(apply(sheet('Symbol,Qty,Avg cost,Date', 'A,1,2,1969-12-31')).notes, [one]);
  });

  it('does not count the date of a row that is left out anyway', () => {
    assert.deepStrictEqual(apply(sheet('Symbol,Qty,Avg cost,Date', 'A,1,--,soon', 'B,-1,2,soon', 'C,0,2,soon', 'VMFXX,5,1,soon')).notes, []);
  });

  it('says so in the broker files with dates too', () => {
    const parsedFile = (...rows: string[]): ParsedFile => {
      const r = interpretSheets(sheet(...rows), 'x.csv');
      assert.strictEqual(r.kind, 'parsed');
      return (r as { file: ParsedFile }).file;
    };
    const jpm = parsedFile('Asset Strategy,Ticker,Quantity,Unit Cost,Unrealized G/L Amt,Acquisition Date', 'Equity,HD,1,2,0,01/01/1901', 'Equity,V,1,2,0,Multiple', 'Equity,KO,1,2,0,03/04/2024');
    assert.deepStrictEqual([jpm.holdings.map((h) => h.buyDate), jpm.notes], [[undefined, undefined, '2024-03-04'], [`2 ${two}`]]);
    const m1 = parsedFile('SYMBOL,ACQ DT,QTY,WASH SALE INDICATOR,COST BASIS', 'VOO,2999-01-01,1,N,450', 'VOO,2024-01-02,3,N,1050');
    assert.deepStrictEqual([m1.holdings.map((h) => h.buyDate), m1.notes], [[undefined], [one]]);
  });
});

describe('two columns with a price', () => {
  it('takes the title that says most clearly what was paid', () => {
    const g = guessColumns(sheet('Symbol,Qty,Avg Price,Buy Rate', 'A,1,2,3'));
    assert.strictEqual(g.price, 2);
  });
});

describe('currency, exchange and broker of an unknown file', () => {
  const skippedAll = (file: ParsedFile, label: string): void => assert.deepStrictEqual([held(file), left(file)[0]?.split(': ')[1]], [[], 'other-market'], label);
  const price = { symbol: 0, quantity: 1, price: 2 };

  it('reads every column that names a currency, and all of them must fit', () => {
    for (const title of ['Price Currency', 'Cost Currency', 'Trade Currency', 'CurrencyPrimary', 'Local CCY', 'Currency (Price / share)', 'Base Currency', 'Currency Code']) {
      for (const code of ['EUR', 'SEK', 'GBX']) skippedAll(apply(sheet(`Symbol,Qty,Avg cost,${title}`, `VOLV,2,250,${code}`), price), `${title} ${code}`);
      assert.strictEqual(apply(sheet(`Symbol,Qty,Avg cost,${title}`, 'AAPL,2,250,USD'), price).holdings.length, 1, title);
    }
    skippedAll(apply(sheet('Symbol,Qty,Avg cost,Currency,Price Currency', 'AAPL,2,250,USD,EUR'), price), 'one of two');
    assert.strictEqual(apply(sheet('Symbol,Qty,Avg cost,Currency Hedged,Currency Gain', 'AAPL,2,250,No,12.50'), price).holdings.length, 1, 'no currencies in these');
    skippedAll(apply(sheet('Symbol,Qty,Avg cost,Currency', 'AAPL,2,250,Zloty'), price), 'unknown code in the Currency column');
  });

  it('takes a currency in brackets in the price title for foreign', () => {
    for (const title of ['Avg cost (SEK)', 'Avg cost (KRW)', 'Price (p)', 'Avg cost (GBX)', 'Avg cost (GBp)', 'Cost (in NOK)', 'Avg cost (PLN)']) {
      skippedAll(apply(sheet(`Symbol,Qty,${title}`, 'VOLV,2,250'), price), title);
    }
    for (const title of ['Avg cost (LTP)', 'Avg cost (NET)', 'Avg cost (per share)', 'Avg cost (USD)', 'Avg cost (ALL)', 'Avg cost (incl. fees)', 'Avg cost (P&L)']) {
      assert.strictEqual(apply(sheet(`Symbol,Qty,${title}`, 'AAPL,2,250'), price).holdings.length, 1, title);
    }
    skippedAll(apply(sheet('Symbol,Qty,Total cost (CHF)', 'NESN,2,250'), { symbol: 0, quantity: 1, totalCost: 2 }), 'total');
  });

  it('knows exchange columns by other names, when their values are exchanges', () => {
    for (const title of ['Market', 'Exchange Code', 'Listing', 'Listing Exchange']) {
      for (const place of ['TSX', 'LSE', 'XETRA', 'ASX']) skippedAll(apply(sheet(`Symbol,Qty,Avg cost,${title}`, `SHOP,2,250,${place}`)), `${title} ${place}`);
      assert.deepStrictEqual(apply(sheet(`Symbol,Qty,Avg cost,${title}`, 'INFY,2,250,NSE'), { market: 'US' }).holdings.map((h) => h.market), ['NSE'], title);
    }
    for (const value of ['Equity', 'US', 'Stocks', 'Cash', 'Open']) {
      assert.deepStrictEqual(apply(sheet('Symbol,Qty,Avg cost,Market', `INFY,2,250,${value}`), { market: 'NSE' }).holdings.map((h) => h.market), ['NSE'], value);
    }
    skippedAll(apply(sheet('Symbol,Qty,Avg cost,Market', 'RELIANCE,2,250,LSE'), { market: 'NSE' }), 'foreign exchange on an Indian file');
    skippedAll(apply(sheet('Symbol,Qty,Avg cost,Exchange,Market', 'SHOP,2,250,NYSE,TSX')), 'either column');
  });

  it('takes the files of crypto exchanges for coins', () => {
    for (const name of ['kraken.csv', 'binance_export.csv', 'gemini.csv', 'coinbase.csv', 'CoinDCX.csv', 'coinswitch.csv', 'wazirx.csv', 'ZebPay.csv', 'kucoin.csv', 'crypto.com.csv']) {
      const g = guessColumns(sheet('Symbol,Quantity,Avg Price', 'BTC,1,2'), name);
      assert.strictEqual(g.market, 'CRYPTO', name);
      assert.notStrictEqual(g.broker, 'Other', name);
    }
  });

  it('knows WazirX and ZebPay, and that they deal in rupees', () => {
    for (const [name, broker] of [['wazirx.csv', 'WazirX'], ['zebpay holdings.csv', 'ZebPay']]) {
      const sheets = sheet('Coin,Quantity,Avg Buy Price', 'BTC,0.1,5000000');
      const g = guessColumns(sheets, name);
      assert.strictEqual(g.broker, broker);
      const file = applyColumns(sheets, { ...g, symbol: 0, quantity: 1, price: 2 });
      skippedAll(file, broker);
      assert.match(file.notes.join(), /rupees.*US dollars/);
    }
    skippedAll(apply(sheet('coin,qty,avg_buy_price,current_value_inr', 'BTC,0.1,5000000,600000'), { symbol: 0, quantity: 1, price: 2 }), 'current_value_inr');
  });

  it('takes S$ and R$ for other dollars', () => {
    for (const amount of ['S$10', 'R$10', 'C$10', 'HK$10']) skippedAll(apply(sheet('Symbol,Qty,Avg cost', `ABC,2,${amount}`), price), amount);
  });

  it('takes an Indian ISIN on the US market for another market, unless the row says dollars', () => {
    skippedAll(apply(sheet('Symbol,ISIN,Qty,Avg cost', 'INFY,INE009A01021,2,1500'), { market: 'US' }), 'INFY');
    assert.strictEqual(apply(sheet('Symbol,ISIN,Qty,Avg cost,Currency', 'INFY,INE009A01021,2,20,USD'), { market: 'US' }).holdings.length, 1);
    assert.strictEqual(apply(sheet('Symbol,ISIN,Qty,Avg cost', 'INFY,INE009A01021,2,$20'), { market: 'US' }).holdings.length, 1);
    assert.strictEqual(apply(sheet('Symbol,ISIN,Qty,Avg cost', 'INFY,INE009A01021,2,1500'), { market: 'NSE' }).holdings.length, 1);
  });

  it('does not take the words portfolio positions for Fidelity', () => {
    assert.strictEqual(guessColumns(sheet('Symbol,Qty', 'A,1'), 'Portfolio_Positions_Jan-15-2026.csv').broker, 'Other');
    assert.strictEqual(guessColumns(sheet('Symbol,Qty', 'A,1'), 'fidelity.csv').broker, 'Fidelity');
  });
});

describe('corners of column matching', () => {
  const price = { symbol: 0, quantity: 1, price: 2 };

  it('does not take a row for rupees when the table speaks of dollars too', () => {
    assert.strictEqual(apply(sheet('Symbol,Qty,Avg cost,Value (INR),Value (USD)', 'AAPL,2,18,3000,36'), { ...price, market: 'US' }).holdings.length, 1);
  });

  it('knows foreign codes in a price title without brackets', () => {
    for (const code of ['CHF', 'GBP', 'JPY', 'HKD']) assert.deepStrictEqual(held(apply(sheet(`Symbol,Qty,Avg cost ${code}`, 'ABC,2,18'), price)), [], code);
  });

  it('takes CASH for a ticker only with a price, and stablecoins for cash', () => {
    const us = apply(sheet('Symbol,Qty,Avg cost', 'CASH,10,45', 'CASHI,10,45', 'Cash & equivalents,10,1'));
    assert.deepStrictEqual([us.holdings.map((h) => h.symbol), left(us)], [['CASH', 'CASHI'], ['Cash & equivalents: cash']]);
    assert.deepStrictEqual(left(apply(sheet('Symbol,Qty,Avg cost', 'CASH,10,'), price)), ['CASH: cash']);
    assert.deepStrictEqual(left(apply(sheet('Symbol,Qty,Avg cost', 'USDC,10,1'), { market: 'CRYPTO' })), ['USDC: cash']);
  });
});

describe('the currency an account is kept in', () => {
  const price = { symbol: 0, quantity: 1, price: 2 };
  const rows = (titles: string, cells: string): number => apply(sheet(`Symbol,Qty,Avg cost,${titles}`, `AAPL,2,250,${cells}`), price).holdings.length;

  it('does not count beside the currency of the price', () => {
    for (const title of ['Base Currency', 'Account Currency', 'Home Currency', 'Reporting Currency', 'BaseCurrency', 'Account CCY']) {
      for (const other of ['Currency', 'Price Currency', 'CurrencyPrimary']) {
        assert.strictEqual(rows(`${other},${title}`, 'USD,EUR'), 1, `${other}, ${title}`);
        assert.strictEqual(rows(`${title},${other}`, 'USD,EUR'), 0, `${title}, ${other}`);
      }
    }
  });

  it('counts when it is the only one that says a currency', () => {
    for (const title of ['Base Currency', 'Account Currency', 'Home Currency', 'Reporting Currency']) {
      assert.deepStrictEqual([rows(title, 'EUR'), rows(title, 'USD'), rows(`Currency,${title}`, ',EUR'), rows(`Currency Hedged,${title}`, 'No,EUR')], [0, 1, 0, 0], title);
    }
  });
});

describe('other dollars, other rupees and short titles', () => {
  const price = { symbol: 0, quantity: 1, price: 2 };
  const count = (titles: string, row: string, change = {}): number => apply(sheet(titles, row), { ...price, ...change }).holdings.length;

  it('takes "dollar" for the US dollar only alone or after a US word', () => {
    for (const name of ['Canadian Dollar', 'Canada Dollars', 'Australian Dollar', 'Hong Kong Dollar', 'Singapore Dollar', 'CA Dollar', 'New Zealand Dollar', 'CDN$', 'CDN $', 'Can$', 'Jamaican Dollar', 'Taiwan Dollar']) {
      assert.strictEqual(count('Symbol,Qty,Avg cost,Currency', `ABC,2,18,${name}`), 0, name);
      assert.strictEqual(count(`Symbol,Qty,Avg cost in ${name}`, 'ABC,2,18'), 0, `title ${name}`);
    }
    for (const name of ['Dollar', 'Dollars', 'US Dollar', 'U.S. Dollar', 'United States Dollar', 'American Dollars', 'USD', 'US$']) {
      assert.strictEqual(count('Symbol,Qty,Avg cost,Currency', `ABC,2,18,${name}`), 1, name);
    }
    assert.strictEqual(count('Symbol,Qty,Cost basis in Dollars', 'ABC,2,18'), 1);
  });

  it('takes another country\'s rupee for no Indian rupee', () => {
    for (const name of ['Pakistani Rupee', 'Sri Lankan Rupees', 'Nepalese Rupee', 'Mauritian Rupee', 'Indonesian Rupiah']) {
      assert.strictEqual(count('Symbol,Qty,Avg cost,Currency', `ABC,2,18,${name}`, { market: 'NSE' }), 0, name);
    }
    for (const name of ['Rupee', 'Indian Rupees', 'INR', 'Rs']) assert.strictEqual(count('Symbol,Qty,Avg cost,Currency', `ABC,2,18,${name}`, { market: 'NSE' }), 1, name);
  });

  it('knows a currency column titled Curr. or Cur.', () => {
    for (const title of ['Curr.', 'Cur.', 'Curr', 'Cur']) {
      assert.strictEqual(count(`Symbol,Qty,Avg cost,${title}`, 'ABC,2,18,SEK'), 0, title);
      assert.strictEqual(count(`Symbol,Qty,Avg cost,${title}`, 'ABC,2,18,Zloty'), 0, title);
      assert.strictEqual(count(`Symbol,Qty,Avg cost,${title}`, 'ABC,2,18,USD'), 1, title);
    }
    assert.strictEqual(count('Symbol,Qty,Avg cost,Cur. val', 'ABC,2,18,360'), 1);
  });

  it('does not read the column of symbols or ISINs as a currency', () => {
    const coins = apply(sheet('Currency,Amount,Avg cost', 'BTC,1,50000', 'SGD,1,2', 'TRY,1,2'), { ...price, market: 'CRYPTO' });
    assert.deepStrictEqual([coins.holdings.map((h) => h.symbol), left(coins)], [['BTC', 'SGD', 'TRY'], []]);
    assert.strictEqual(apply(sheet('Currency,Qty,Avg cost', 'INE009A01021,2,18'), { symbol: undefined, isin: 0, quantity: 1, price: 2, market: 'NSE' }).holdings.length, 1);
  });

  it('takes an unknown word in a column that holds only the currency for another one', () => {
    for (const title of ['CurrencyPrimary', 'Currency (Price / share)']) assert.strictEqual(count(`Symbol,Qty,Avg cost,${title}`, 'ABC,2,18,Zloty'), 0, title);
  });

  it('knows pence and cents written with a small letter in brackets', () => {
    for (const code of ['GBp', 'GBx', 'ZAc']) assert.strictEqual(count(`Symbol,Qty,Avg cost (${code})`, 'ABC,2,18'), 0, code);
  });

  it('lists a row with a quantity that names nothing', () => {
    const file = apply(sheet('Symbol,Qty,Avg cost', 'KO,1,2', ',5,10'), price);
    assert.deepStrictEqual([file.holdings.length, file.skipped.map((s) => s.reason)], [1, ['unreadable']]);
  });
});
