import * as assert from 'assert';
import { FORMATS } from '../../src/import/brokers';
import { clientNumber, Columns } from '../../src/import/brokers/table';
import { guessColumns } from '../../src/import/columns';
import { applyColumns, interpretSheets, SUPPORTED_BROKERS } from '../../src/import/interpret';
import { readImportFile } from '../../src/import/readFile';
import { Interpretation, ParsedFile, Sheet } from '../../src/import/types';
import { COINBASE_HEADER, FIDELITY_HEADER, OTHER_FILES, ROBINHOOD_HEADER, Sample, SAMPLES } from '../importSamples';

const sheetsOf = (s: Sample): Sheet[] => readImportFile(s.fileName, s.bytes);
const interpret = (s: Sample): Interpretation => interpretSheets(sheetsOf(s), s.fileName);
const lines = (...rows: string[]): Interpretation => interpretSheets(readImportFile('file.csv', Buffer.from(rows.join('\n'))), 'file.csv');

function parsed(r: Interpretation): ParsedFile {
  assert.strictEqual(r.kind, 'parsed', JSON.stringify(r));
  return (r as { file: ParsedFile }).file;
}

/** [symbol or ISIN, quantity, price, account, buy date], short enough to compare with sums done by hand. */
const held = (file: ParsedFile): unknown[] => file.holdings.map((h) => [h.symbol || h.isin, h.quantity, h.buyPrice, ...(h.account || h.buyDate ? [h.account] : []), ...(h.buyDate ? [h.buyDate] : [])]);
const left = (file: ParsedFile): string[] => file.skipped.map((s) => `${s.label}: ${s.reason}`);

describe('recognising broker files', () => {
  for (const [name, sample] of Object.entries(SAMPLES)) {
    it(`${name} is recognised by ${sample.broker} and by nobody else`, () => {
      const sheets = sheetsOf(sample);
      assert.deepStrictEqual(FORMATS.filter((f) => f.read(sheets) !== undefined).map((f) => f.broker), [sample.broker]);
    });
  }

  it('claims no file of a broker it does not know', () => {
    for (const [name, sample] of Object.entries(OTHER_FILES)) {
      const sheets = sheetsOf(sample);
      assert.deepStrictEqual(FORMATS.filter((f) => f.read(sheets) !== undefined).map((f) => f.broker), [], name);
      assert.strictEqual(interpret(sample).kind, 'columns', name);
    }
  });

  it('does not depend on the order of the columns or on extra ones', () => {
    for (const key of ['fidelity', 'm1', 'm1Lots', 'jpMorgan', 'zerodhaKite', 'iciciDirect', 'ibkrFlex', 'tastytrade'] as const) {
      const [sheet] = sheetsOf(SAMPLES[key]);
      const width = Math.max(...sheet.rows.map((r) => r.length));
      const turned = sheet.rows.map((row, i) => (row.length < 3 || /^footnotes/i.test(row[0]) ? row : [...Array<string>(width).keys()].map((c) => row[width - 1 - c] ?? '').concat(i === 0 ? 'Extra' : 'more')));
      const [a, b] = [parsed(interpretSheets([sheet], 'x.csv')), parsed(interpretSheets([{ name: 'x', rows: turned }], 'x.csv'))];
      assert.deepStrictEqual(held(b), held(a), key);
    }
  });

  it('offers column matching when a column it needs is missing', () => {
    const r = lines('Account Number,Account Name,Symbol,Description,Quantity,Last Price,Current Value,Percent Of Account', 'X1,Individual,NVDA,NVIDIA,4,$150.00,$600.00,100%');
    assert.strictEqual(r.kind, 'columns');
    const { guess } = r as Extract<Interpretation, { kind: 'columns' }>;
    assert.deepStrictEqual([guess.symbol, guess.quantity, guess.price, guess.totalCost], [2, 4, undefined, undefined]);
  });

  it('explains why files without a purchase price do not work', () => {
    for (const key of ['vanguard', 'upstox', 'dhan'] as const) {
      const r = interpret(SAMPLES[key]);
      assert.strictEqual(r.kind, 'unsupported');
      assert.match((r as { message: string }).message, new RegExp(`^${SAMPLES[key].broker} leaves the purchase price out of its file`));
    }
    const withCost = lines('Account Number,Investment Name,Symbol,Shares,Share Price,Total Value,Total Cost', '1,FUND,VTI,3,285.10,855.30,600');
    assert.strictEqual(withCost.kind, 'columns');
    assert.strictEqual((withCost as Extract<Interpretation, { kind: 'columns' }>).guess.price, undefined, 'the share price is not what was paid');
  });

  it('refuses a history of trades from an unknown broker', () => {
    const r = lines('Date,Action,Symbol,Quantity,Price,Amount', '01/02/2026,Buy,NVDA,4,100,-400', '01/03/2026,Sell,NVDA,1,110,110');
    assert.strictEqual(r.kind, 'unsupported');
    assert.match((r as { message: string }).message, /transactions/);
  });

  it('says of Interactive Brokers that coins in US dollars are imported too', () => {
    assert.match(SUPPORTED_BROKERS.find((b) => b.name === 'Interactive Brokers')!.caveat!, /Only US and Indian stocks and coins in US dollars are imported\.$/);
  });

  it('lists every supported broker once, with where to find the export', () => {
    const names = SUPPORTED_BROKERS.map((b) => b.name);
    assert.strictEqual(new Set(names).size, names.length);
    for (const name of ['Vanguard', 'Upstox', 'Dhan', 'moomoo']) assert.ok(!names.includes(name), name);
    const parsedBrokers = Object.values(SAMPLES).filter((s) => interpret(s).kind === 'parsed').map((s) => s.broker);
    assert.deepStrictEqual([...names].sort(), [...new Set(parsedBrokers)].sort());
    for (const b of SUPPORTED_BROKERS) assert.ok(b.where.length > 20 && !/[\u2013\u2014]/.test(b.where + (b.caveat ?? '')), b.name);
  });
});

describe('positions of US brokers', () => {
  it('Fidelity: combines Cash and Margin, keeps accounts apart, and is not shifted by the comma at the end', () => {
    const file = parsed(interpret(SAMPLES.fidelity));
    // Individual: 40 for $4,000 and 10 for $1,400 are 50 for $5,400, so $108 each.
    assert.deepStrictEqual(held(file), [['NVDA', 50, 108, '…8761 Individual'], ['NVDA', 3, 120, '…8762 ROTH IRA'], ['FXAIX', 8.5, 200, '…8762 ROTH IRA']]);
    assert.deepStrictEqual(left(file), ['SPAXX: cash', 'NVDA JUN 18 2026 $200 CALL: option', 'UNITED STATES TREAS BILLS ZERO CPN 0.00000% 06/11/2026: bond', 'XYZQ: no-price']);
    assert.deepStrictEqual(file.skipped.map((s) => s.account), ['…8761 Individual', '…8761 Individual', '…8761 Individual', '…8762 ROTH IRA']);
  });

  it('Fidelity: works with only one of the two costs, and never takes the last price instead', () => {
    const row = (total: string, average: string): string => `X1,Individual,NVDA,NVIDIA,4,$150.00,$0,$600.00,$0,0%,$0,0%,100%,${total},${average},Cash,`;
    assert.deepStrictEqual(held(parsed(lines(FIDELITY_HEADER, row('$400.00', '--')))), [['NVDA', 4, 100, '…1 Individual']]);
    assert.deepStrictEqual(held(parsed(lines(FIDELITY_HEADER, row('n/a', '$100.00')))), [['NVDA', 4, 100, '…1 Individual']]);
    const none = parsed(lines(FIDELITY_HEADER, row('', '')));
    assert.deepStrictEqual([held(none), left(none)], [[], ['NVDA: no-price']]);
  });

  it('Schwab: the cost basis is for the whole position', () => {
    const file = parsed(interpret(SAMPLES.schwab));
    // $2,600 / 4, $2,000 / 5, $24,000 / 1,200
    assert.deepStrictEqual(held(file), [['COST', 4, 650, '…761 Individual'], ['BRK.B', 5, 400, '…761 Individual'], ['SCHB', 1200, 20, '…761 Individual']]);
    assert.deepStrictEqual(left(file), ['SWPPX: no-price', 'CALL COSTCO WHSL CORP $950 EXP 06/18/26: option', 'US TREASURY NOTE 4.125% 11/30/2028: bond', 'Cash & Cash Investments: cash']);
  });

  it('Schwab: reads all accounts, each with its own title', () => {
    const file = parsed(interpret(SAMPLES.schwabAll));
    assert.deepStrictEqual(held(file), [['COST', 4, 650, '…761 Individual'], ['COST', 2, 750, '…762 Individual'], ['KR', 12.5, 40, '…763 Roth IRA']]);
    assert.deepStrictEqual(left(file), ['Cash & Cash Investments: cash']);
  });

  it('E*TRADE: the price paid is per share, and 0 means unknown', () => {
    const file = parsed(interpret(SAMPLES.etrade));
    assert.deepStrictEqual(held(file), [['AMD', 30, 80.5, '…8761 Individual Brokerage']]);
    assert.deepStrictEqual(left(file), ['QQQ: no-price', "AMD Jun 18 '26 $150 Call: option", 'CASH: cash']);
  });

  it('Merrill: works the price out from the value and the gain', () => {
    const file = parsed(interpret(SAMPLES.merrill));
    // (3,000 - 600) / 20 = 120 and (2,500 + 1,500) / 100 = 40
    assert.deepStrictEqual(held(file), [['PEP', 20, 120, '…8761 CMA-Edge'], ['PFE', 100, 40, '…8761 CMA-Edge']]);
    assert.deepStrictEqual(left(file), ['PEP: no-price', 'US TREASURY NOTE 1.375% 10/15/2026: bond', 'ML BANK DEPOSIT PROGRAM: cash']);
  });

  it('J.P. Morgan: dollars only, a buy date only when it is one, and nothing after the footnotes', () => {
    const file = parsed(interpret(SAMPLES.jpMorgan));
    assert.deepStrictEqual(held(file), [['HD', 6, 300, undefined, '2024-03-04'], ['V', 2.5, 200]]);
    assert.deepStrictEqual(left(file), ['INVF: other-market', 'QACDS: cash', 'INVENTED CORP 5% 2030: bond']);
  });

  it('Interactive Brokers statement: counts summaries once and leaves other markets out', () => {
    const file = parsed(interpret(SAMPLES.ibkrActivity));
    assert.deepStrictEqual(held(file), [['ADBE', 1000, 350.5, '…8761'], ['BRK.B', 4, 400, '…8761'], ['INFY', 15, 1400, '…8761']]);
    assert.deepStrictEqual(file.holdings.map((h) => h.market), ['US', 'US', 'NSE']);
    assert.deepStrictEqual(left(file), ['VUAA: other-market', '700: other-market', 'TSLA: short', 'ADBE 18JUN26 400 C: option']);
  });

  it('Interactive Brokers statement: says so when it has no positions', () => {
    assert.strictEqual(lines('Statement,Header,Field Name,Field Value', 'Statement,Data,BrokerName,Interactive Brokers').kind, 'empty');
  });

  it('Interactive Brokers Flex: adds up lots only where there is no summary', () => {
    const file = parsed(interpret(SAMPLES.ibkrFlex));
    // ADBE in the second account: $1,000 / 4. ORCL: ($200 + $360) / 5 = 112.
    assert.deepStrictEqual(held(file), [['ADBE', 10, 350, '…8761'], ['ADBE', 4, 250, '…8762'], ['ORCL', 5, 112, '…8762']]);
    assert.deepStrictEqual(left(file), ['TSLA: short', 'ASML: other-market', 'ADBE 260618C00400000: option']);
  });

  it('M1: takes the exact cost behind a rounded price, and puts tax lots together', () => {
    // $1,005 / 40 = 25.125, which the file rounds to 25.13.
    assert.deepStrictEqual(held(parsed(interpret(SAMPLES.m1))), [['VOO', 2.5, 400], ['SCHD', 40, 25.125]]);
    // ($450 + $1,050) / 4 = 375, held since the oldest lot.
    assert.deepStrictEqual(held(parsed(interpret(SAMPLES.m1Lots))), [['VOO', 4, 375, undefined, '2023-06-01'], ['SCHD', 10, 25, undefined, '2024-02-02']]);
  });

  it('tastytrade: stocks only, with prices signed like cash', () => {
    const file = parsed(interpret(SAMPLES.tastytrade));
    assert.deepStrictEqual(held(file), [['PLTR', 100, 100, '…8761'], ['F', 50, 10, '…8761']]);
    assert.deepStrictEqual(left(file), ['PLTR 260618C00200000: option', '/ESH6: other-market']);
    const bare = lines('Account,Symbol,Type,Quantity,Exp Date,DTE,Strike Price,Call/Put', '1,PLTR,STOCK,100,,,,');
    assert.strictEqual(bare.kind, 'unsupported');
    assert.match((bare as { message: string }).message, /Trade Price column/);
  });
});

describe('positions of Indian brokers', () => {
  it('Zerodha Kite', () => {
    const file = parsed(interpret(SAMPLES.zerodhaKite));
    assert.deepStrictEqual(held(file), [['TATASTEEL-BE', 200, 120.55], ['NIFTYBEES', 15, 210], ['M&M', 4, 1500.25]]);
    assert.deepStrictEqual(left(file), ['736GS2052-GS: bond']);
  });

  it('Zerodha Console: counts pledged shares, reads each holding once, and keeps traded funds', () => {
    const file = parsed(interpret(SAMPLES.zerodhaConsole));
    // 60 available + 30 + 10 pledged. The 50 long-term ones are among the available.
    assert.deepStrictEqual(held(file), [['TATASTEEL', 100, 120.5, '…8761'], ['NIFTYBEES', 10, 220, '…8761']]);
    assert.deepStrictEqual(left(file), ['NEWGIFT: no-price', 'INVENTED FLEXI CAP FUND - DIRECT PLAN: fund']);
  });

  it('Zerodha Console: uses the combined sheet when it is the only one', () => {
    const file = parsed(interpretSheets(sheetsOf(SAMPLES.zerodhaConsole).filter((s) => s.name === 'Combined'), 'x.xlsx'));
    assert.deepStrictEqual(held(file), [['TATASTEEL', 100, 120.5, '…8761'], ['NIFTYBEES', 10, 220, '…8761']]);
    assert.deepStrictEqual(left(file), ['NEWGIFT: no-price', 'INVENTED FLEXI CAP FUND - DIRECT PLAN: fund']);
  });

  it('Groww: by ISIN, without the filler row', () => {
    const file = parsed(interpret(SAMPLES.groww));
    assert.deepStrictEqual(held(file), [['INE009A01021', 30, 1400, '…8761'], ['INF000Z01CD7', 60, 50, '…8761']]);
    assert.deepStrictEqual(left(file), ['INVENTED 9% NCD 2030: bond']);
    assert.ok(file.holdings.every((h) => h.symbol === '' && h.market === 'NSE'));
  });

  it('Groww: explains that the mutual fund statement does not work', () => {
    const r = lines('Scheme Name,AMC,Category,Sub-category,Folio No.,Source,Units,Invested Value,Current Value,Returns,XIRR', 'Invented Fund,Invented,Equity,Flexi,123,Groww,10,100,120,20,5');
    assert.strictEqual(r.kind, 'unsupported');
    assert.match((r as { message: string }).message, /mutual funds/);
  });

  it('Angel One: counts pledged shares through the total and drops the total row', () => {
    const file = parsed(interpret(SAMPLES.angelOne));
    assert.deepStrictEqual(held(file), [['INE009A01021', 12, 1450.5, '…8761'], ['INE081A01020', 100, 110, '…8761']]);
    assert.deepStrictEqual(file.skipped, []);
  });

  it("ICICI Direct: never uses its own stock codes, not even when the ISIN can't be read", () => {
    const file = parsed(interpret(SAMPLES.iciciDirect));
    assert.deepStrictEqual(held(file), [['INE009A01021', 25, 1300.1], ['INE081A01020', 40, 160]]);
    assert.ok(file.holdings.every((h) => h.symbol === ''));
    const broken = parsed(lines('Stock Symbol,Company Name,ISIN Code,Qty,Average Cost Price', 'HDFC,INVENTED LIMITED,INE00,5,100'));
    assert.deepStrictEqual([held(broken), left(broken)], [[], ['INVENTED LIMITED: unreadable']]);
  });

  it('Fyers: takes the exchange from the name', () => {
    const file = parsed(interpret(SAMPLES.fyers));
    assert.deepStrictEqual(file.holdings.map((h) => [h.symbol, h.market, h.isin, h.quantity, h.buyPrice, h.account]), [['INFY-EQ', 'NSE', 'INE009A01021', 8, 1500, '…8761'], ['INVENTED-A', 'BSE', 'INE000Z01029', 100, 80, '…8761']]);
    const variant = parsed(lines('Name,Qty,Buy price,Invested,Current,Unrealised P&L,Previous close,ISIN', 'NSE:INFY-EQ,8,1500,12000,12800,800,1600,INE009A01021'));
    assert.deepStrictEqual(held(variant), [['INFY-EQ', 8, 1500]]);
  });
});

describe('rows that cannot be trusted', () => {
  it('refuses a row whose amounts have commas but no quotes', () => {
    const header = 'Symbol,Quantity,Price Paid $,Value $';
    const file = parsed(lines(header, 'NVDA,20,$1,234.50,$24,690.00', 'AMD,10,$80.50,$1200.00', 'QQQ,5,"$1,400.00","$7,500.00",,', 'TOTAL,,,33,390.00'));
    assert.deepStrictEqual(held(file), [['AMD', 10, 80.5], ['QQQ', 5, 1400]]);
    assert.deepStrictEqual(left(file), ['NVDA: unreadable']);
  });

  it('does the same in files that do not go through the common reader', () => {
    const schwab = lines('"Individual ...761",,,,', 'Symbol,Description,Quantity,Cost Basis,Ratings,Security Type', 'COST,COSTCO,4,$2,600.00,B,Equity', 'KR,KROGER,5,$200.00,B,Equity');
    assert.deepStrictEqual([held(parsed(schwab)), left(parsed(schwab))], [[['KR', 5, 40, '…761 Individual']], ['COST: unreadable']]);
    const flex = lines('CurrencyPrimary,AssetClass,Symbol,Position,CostBasisPrice,CostBasisMoney', 'USD,STK,ADBE,10,1,350.00,13,500.00', 'USD,STK,ORCL,2,100,200');
    assert.deepStrictEqual([held(parsed(flex)), left(parsed(flex))], [[['ORCL', 2, 100]], ['ADBE: unreadable']]);
  });

  it('makes a symbol of a history unknown when one of its trades is shifted', () => {
    const file = parsed(lines(ROBINHOOD_HEADER, '2/2/2025,2/2/2025,2/3/2025,NVDA,x,Buy,20,$1,234.50,($24,690.00)', '1/3/2025,1/3/2025,1/3/2025,,Deposit,ACH,,,$1,000.00', '1/2/2025,1/2/2025,1/3/2025,NVDA,x,Buy,1,$100.00,($100.00)', '1/2/2025,1/2/2025,1/3/2025,AMD,x,Buy,1,$100.00,($100.00)'));
    assert.deepStrictEqual([held(file), left(file)], [[['AMD', 1, 100, undefined, '2025-01-02']], ['NVDA: unreadable']]);
    const coins = parsed(lines(COINBASE_HEADER, 'a,2025-01-01 09:00:00 UTC,Buy,BTC,0.5,USD,$80,000.00,$40,000.00,$40,200.00,$200.00,Bought'));
    assert.deepStrictEqual([held(coins), left(coins)], [[], ['BTC: unreadable']]);
  });

  it('refuses a price per share that is nothing like the total cost, but accepts fees and adjustments', () => {
    const row = (symbol: string, total: string, average: string, quantity = '20'): string => `X1,Individual,${symbol},NAME,${quantity},,,,,,,,,${total},${average},Cash,`;
    const file = parsed(
      lines(
        FIDELITY_HEADER,
        row('AAA', '$24690.00', '$1.00'),
        row('BBB', '$234.50', '$100.00'),
        row('CCC', '$2200.00', '$100.00'), // 10% more than the price times the quantity: fees or a wash sale
        row('DDD', '$48.00', '$0.00', '10000'), // $0.0048 each, rounded away
      ),
    );
    assert.deepStrictEqual(held(file), [['CCC', 20, 100, '…1 Individual'], ['DDD', 10000, 0.0048, '…1 Individual']]);
    assert.deepStrictEqual(left(file), ['AAA: unreadable', 'BBB: unreadable']);
  });

  it('drops empty positions and lists short ones', () => {
    const file = parsed(lines('Symbol,Quantity,Price Paid $,Value $', 'NVDA,0,100,0', 'AMD,-5,100,500', 'KO,five,100,500'));
    assert.deepStrictEqual([held(file), left(file)], [[], ['AMD: short', 'KO: unreadable']]);
  });
});

describe('hostile and odd files', () => {
  const EXTREME = ['__proto__', 'constructor', 'NaN', '1e308', '-5', '0', '999999999999999999', '=1+1', '٣', 'a'.repeat(5000), '"', '<b>x</b>'];

  it('says that a file with only a header has no holdings', () => {
    for (const [name, sample] of Object.entries(SAMPLES)) {
      if (interpret(sample).kind !== 'parsed' || name === 'ibkrActivity') continue;
      const sheets = sheetsOf(sample);
      const cut = sheets.map((sheet) => {
        for (let n = 1; n <= sheet.rows.length; n++) {
          const rows = sheet.rows.slice(0, n);
          if (FORMATS.some((f) => f.read([{ ...sheet, rows }]))) return { ...sheet, rows };
        }
        return sheet;
      });
      assert.strictEqual(interpretSheets(cut, sample.fileName).kind, 'empty', name);
    }
    assert.strictEqual(interpretSheets([], 'x.csv').kind, 'empty');
    assert.strictEqual(interpretSheets([{ name: 'x', rows: [] }], 'x.csv').kind, 'empty');
    assert.strictEqual(lines('just some text', 'and more').kind, 'empty');
  });

  it('never crashes and never gives an impossible holding, whatever a column holds', () => {
    for (const [name, sample] of Object.entries({ ...SAMPLES, ...OTHER_FILES })) {
      const sheets = sheetsOf(sample);
      const width = Math.max(...sheets.flatMap((s) => s.rows.map((r) => r.length)));
      for (let column = 0; column < width; column++) {
        for (const value of EXTREME) {
          const changed = sheets.map((s) => ({ ...s, rows: s.rows.map((row, i) => (i % 2 === 0 ? row : row.map((cell, c) => (c === column ? value : cell)))) }));
          const r = interpretSheets(changed, sample.fileName);
          if (r.kind !== 'parsed') continue;
          for (const h of r.file.holdings) {
            const ok = h.quantity > 0 && h.buyPrice > 0 && Number.isFinite(h.quantity) && Number.isFinite(h.buyPrice) && /^(?:[A-Z0-9][A-Z0-9.&_-]{0,19})?$/.test(h.symbol) && (h.symbol !== '' || h.isin !== undefined);
            assert.ok(ok, `${name}, column ${column}, ${value.slice(0, 20)}: ${JSON.stringify(h)}`);
          }
        }
      }
    }
  }).timeout(30_000);

  it('refuses more than 500 holdings with a clear message', () => {
    const letters = (n: number): string => String.fromCharCode(65 + (n % 26), 65 + (Math.floor(n / 26) % 26), 65 + Math.floor(n / 676));
    const rows = (n: number): string[] => ['Symbol,Name,Quantity,Avg. Price,Cost Basis,Unrealized Gain ($)', ...Array.from({ length: n }, (_, i) => `Q${letters(i)},x,1,10,10,0`)];
    assert.strictEqual(parsed(lines(...rows(500))).holdings.length, 500);
    const r = lines(...rows(501));
    assert.strictEqual(r.kind, 'unsupported');
    assert.match((r as { message: string }).message, /501 holdings.*500/);
  });

  it('reads 200,000 rows quickly and does not list them all', () => {
    const many = (line: (i: number) => string[]): string[][] => Array.from({ length: 199_990 }, (_, i) => line(i));
    const day = (i: number): string => `${1 + (Math.floor(i / 30) % 12)}/${1 + (i % 28)}/2024`;
    const files: string[][][] = [
      [FIDELITY_HEADER.split(','), ...many((i) => ['X1', 'Individual', i % 2 ? 'NVDA' : '???', 'x', '1', '', '', '', '', '', '', '', '', '10', '10', 'Cash', ''])],
      [ROBINHOOD_HEADER.split(','), ...many((i) => [day(i), '', '', 'NVDA', '', i % 3 === 0 ? 'SPL' : i % 3 === 1 ? 'Buy' : 'BCXL', '1', '$10.00', '$10.00'])],
      [ROBINHOOD_HEADER.split(','), ...many((i) => [day(i), '', '', 'NVDA', '', i % 2 ? 'Sell' : 'Buy', '1', '$10.00', '$10.00'])],
      [COINBASE_HEADER.split(','), ...many((i) => [String(i), '2025-01-01 00:00:00 UTC', i % 2 ? 'Convert' : 'Buy', 'ETH', '1', 'USD', '$1', '$1', '$1', '$0', 'Converted 1 ETH to 1 BTC'])],
      [['foo', 'bar'], ...many(() => ['Sell', 'x'])],
    ];
    files.forEach((rows, i) => {
      const start = Date.now();
      const r = interpretSheets([{ name: 'x', rows }], 'x.csv');
      assert.ok(Date.now() - start < 4000, `file ${i} took ${Date.now() - start} ms`);
      if (r.kind === 'parsed') assert.ok(r.file.skipped.length <= 500);
      if (i === 0) assert.match(parsed(r).notes.join(), /99,495 more rows/);
    });
  }).timeout(30_000);
});

describe('the account a file is of', () => {
  /** The accounts of the sample when `from` in it reads `to`. */
  const accounts = (sample: Sample, from: string, to: string): Array<string | undefined> => {
    const sheets = sheetsOf(sample).map((s) => ({ ...s, rows: s.rows.map((row) => row.map((cell) => cell.replace(from, to))) }));
    const file = parsed(interpretSheets(sheets, sample.fileName));
    return [...new Set([...file.holdings, ...file.skipped].map((item) => item.account))];
  };

  /** Without it, importing a second account with "Replace" takes the first one away without a word. */
  const cases: Array<[Sample, string, string]> = [
    [SAMPLES.ibkrActivity, 'U0098761', 'U0091111'],
    [SAMPLES.zerodhaConsole, 'ZZ98761', 'ZZ91111'],
    [SAMPLES.groww, '9900098761', '9900091111'],
    [SAMPLES.angelOne, 'Z98761', 'Z91111'],
    [SAMPLES.fyers, 'ZF98761', 'ZF91111'],
    [SAMPLES.coinbase, '000000098761', '000000091111'],
  ];
  for (const [sample, from, to] of cases) {
    it(`${sample.broker}: comes from the lines above the table`, () => {
      assert.deepStrictEqual([accounts(sample, from, from), accounts(sample, from, to)], [['…8761'], ['…1111']]);
    });

    it(`${sample.broker}: there is none when those lines have no number`, () => {
      assert.deepStrictEqual(accounts(sample, from, 'Invented Person'), [undefined]);
    });
  }

  /** The sample of Angel One with `above` in place of the lines over its table, and `more` under it. */
  const under = (above: string[][], more: string[][] = []): ParsedFile => {
    const [sheet] = sheetsOf(SAMPLES.angelOne);
    const table = sheet.rows.slice(sheet.rows.findIndex((row) => row[0] === 'Company Name'));
    return parsed(interpretSheets([{ name: sheet.name, rows: [...above, ...table, ...more] }], SAMPLES.angelOne.fileName));
  };
  const accountsOf = (file: ParsedFile): Array<string | undefined> => [...new Set(file.holdings.map((h) => h.account))];

  it('reads the number of a client however its line is written, and keeps four digits', () => {
    for (const above of [
      ['Client ID', 'AB98761'],
      ['Client ID: AB98761'],
      ['Client ID - AB98761'],
      ['Client ID-AB98761'],
      ['Client ID :', 'AB98761'],
      ['Client ID:', '', 'AB98761'],
      ['', 'Client ID', '', '', 'AB98761', 'Date of Download', '15-01-2026'],
      ['Client ID', '9900 098 761'],
      ['Client ID', '9900-098-761'],
      ['Client ID: 9900 098 761'],
      ['Client ID', 'AB 98761'],
      ['Client ID', 'AB-98761'],
      ['Unique Client Code', '9900098761'],
      ['Client Code', '98761'],
      ['UCC: 9900098761'],
    ]) {
      const file = under([above]);
      assert.deepStrictEqual(accountsOf(file), ['…8761'], above.join('|'));
      for (const part of ['98761', '098 761', '098-761', '9900']) assert.ok(!JSON.stringify(file).includes(part), `${above.join('|')}: ${part}`);
    }
  });

  it('takes nothing else for the number of a client', () => {
    const others = ['ABCDE1234F', 'ABCDE 1234 F', 'ABCDE-1234-F', '+91 98765 43210', '+91-9876543210', 'a98761@example.com', '15-01-2026', '15 01 2026', '2026-01-15', '15/01/2026', '15.01.2026', '15 Jan 2026', 'Jan 2026', 'Invented Person', 'Not available', 'All', 'Multiple', 'AB98761, CD91111', 'AB98761 CD91111', '1234567 7654321', '12'];
    for (const value of others) {
      assert.deepStrictEqual(accountsOf(under([['Client ID', value]])), [undefined], value);
      assert.deepStrictEqual(accountsOf(under([[`Client ID: ${value}`, '98761']])), [undefined], `in one cell: ${value}`);
    }
    for (const above of [['Client ID'], ['Client ID', '', '15-01-2026'], ['Client ID', 'Date of Download', '15-01-2026'], ['User ID', '98761'], ['Client ID AB98761'], ['Client Name', '98761']]) {
      assert.deepStrictEqual(accountsOf(under([above])), [undefined], above.join('|'));
    }
  });

  it('walks a long line of titles once', () => {
    const header = ['Company Name', 'ISIN'];
    for (const line of [Array<string>(400_000).fill('UCC'), Array.from({ length: 400_000 }, (_, i) => (i % 1_000 === 0 ? 'UCC' : ''))]) {
      const start = Date.now();
      assert.strictEqual(clientNumber({ rows: [line, header], headerRow: 1, columns: new Columns(header) }), undefined);
      // It took many times this when the rest of the line was copied for every title, and takes a tenth of it now.
      assert.ok(Date.now() - start < 5_000, `${Date.now() - start} ms`);
    }
  }).timeout(120_000);

  it('looks only above the table for it', () => {
    const stock = ['Client ID', 'INE009A01021', '', '', '5', '5', '0', '100', '110', '500', '550', '50', '0', '0'];
    for (const more of [[['Client ID', '98761']], [['Client ID: 98761']], [stock]]) assert.deepStrictEqual(accountsOf(under([], more)), [undefined], more[0].join('|'));
  });

  it('Coinbase: finds the ID wherever it stands on the line about the user', () => {
    const id = '00000000-0000-0000-0000-000000098761';
    const trade = 'a1,2025-01-01 09:00:00 UTC,Buy,BTC,0.5,USD,$80000.00,$40000.00,$40200.00,$200.00,Bought 0.5 BTC for 40200 USD';
    for (const user of [`User,Invented Person,${id}`, `User,${id}`, `User,Invented Person,someone@example.com,${id}`, `User:,Invented Person,${id}`]) {
      const file = parsed(lines(user, COINBASE_HEADER, trade));
      assert.deepStrictEqual(accountsOf(file), ['…8761'], user);
      for (const part of ['98761', 'Invented', 'someone']) assert.ok(!JSON.stringify(file).includes(part), `${user}: ${part}`);
    }
  });

  it('is not thrown by a row without cells above the table', () => {
    for (const sample of [SAMPLES.coinbase, SAMPLES.zerodhaConsole, SAMPLES.groww, SAMPLES.angelOne, SAMPLES.fyers]) {
      const sheets = sheetsOf(sample).map((s) => ({ ...s, rows: [[], ...s.rows] }));
      assert.deepStrictEqual(accountsOf(parsed(interpretSheets(sheets, sample.fileName))), ['…8761'], sample.broker);
    }
  });

  const statement = (number: string, more: string[] = [], positions = ['Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Quantity,Cost Price,Cost Basis', 'Open Positions,Data,Summary,Stocks,USD,ADBE,1,100,100']) =>
    parsed(lines('Statement,Header,Field Name,Field Value', 'Account Information,Header,Field Name,Field Value', `Account Information,Data,Account,"${number}"`, ...more, ...positions)).holdings.map((h) => h.account);

  it('Interactive Brokers statement: takes one account number, also a masked one', () => {
    for (const [field, label] of [
      ['U1111111', '…1111'],
      ['U***1234', '…1234'],
      ['U***1234 (Custom Consolidated)', '…1234'],
      ['U1111111 (Custom Consolidated)', '…1111'],
      ['U1234567F', '…4567'],
      ['U***1234F (Custom Consolidated)', '…1234'],
      ['All', undefined],
      ['Multiple', undefined],
      ['', undefined],
      ['U1111111, U2222222', undefined],
      ['U1111111F, U2222222', undefined],
      ['ABCDE1234F', undefined],
      ['+91 98765 43210', undefined],
      ['a1234@example.com', undefined],
      ['u1234567@example.com', undefined],
      ['15-01-2026', undefined],
      ['Invented Person', undefined],
      ['U***1111, U***2222 (Custom Consolidated)', undefined],
    ]) {
      assert.deepStrictEqual(statement(field!), [label], field);
    }
  });

  it('Interactive Brokers statement: puts the number before the alias, and the account of a row first', () => {
    const alias = 'Account Information,Data,Account Alias,Joint';
    assert.deepStrictEqual(statement('U1111111', [alias]), ['…1111 Joint']);
    assert.deepStrictEqual(statement('All', [alias]), ['Joint']);
    const consolidated = [
      'Open Positions,Header,DataDiscriminator,Account,Asset Category,Currency,Symbol,Quantity,Cost Price,Cost Basis',
      'Open Positions,Data,Summary,U3333333,Stocks,USD,ADBE,1,100,100',
      'Open Positions,Data,Summary,,Stocks,USD,ORCL,1,100,100',
    ];
    assert.deepStrictEqual(statement('U1111111', [], consolidated), ['…3333', '…1111']);
  });
});

describe('privacy of imported files', () => {
  /** Every run of five characters of a number, so that no part of it can slip through. */
  const pieces = (secret: string): string[] => (/^\d+$/.test(secret) ? Array.from({ length: Math.max(1, secret.length - 4) }, (_, i) => secret.slice(i, i + 5)) : [secret]);

  it('lets no account number or name out of any file', () => {
    for (const [name, sample] of Object.entries({ ...SAMPLES, ...OTHER_FILES })) {
      const text = JSON.stringify(interpret(sample));
      for (const secret of [...sample.secrets, '98761']) for (const piece of pieces(secret)) assert.ok(!text.includes(piece), `${name}: ${piece}`);
    }
  });

  it('nor when the numbers are in the wrong columns', () => {
    const secret = '200098761';
    for (const [name, sample] of Object.entries({ ...SAMPLES, ...OTHER_FILES })) {
      const sheets = sheetsOf(sample);
      const width = Math.max(...sheets.flatMap((s) => s.rows.map((r) => r.length)));
      for (let column = 0; column < width; column++) {
        const changed = sheets.map((s) => ({ ...s, rows: s.rows.map((row, i) => (i % 2 === 0 ? row : row.map((cell, c) => (c === column ? secret : cell)))) }));
        const r = interpretSheets(changed, `statement ${secret}.csv`);
        const texts = r.kind === 'parsed' ? [r.file.broker, ...r.file.notes, ...r.file.skipped.flatMap((s) => [s.label, s.account]), ...r.file.holdings.flatMap((h) => [h.symbol, h.account, h.name])] : [JSON.stringify(r)];
        for (const piece of pieces(secret)) assert.ok(!texts.join('\n').includes(piece), `${name}, column ${column}: ${texts.join(' | ')}`);
      }
    }
  });
});

describe('histories that are not holdings', () => {
  it('are refused when an unknown broker lists sales', () => {
    const files: Record<string, string[]> = {
      zerodhaTradebook: ['symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,trade_id,order_id', 'INFY,INE009A01021,2025-01-02,NSE,EQ,EQ,buy,false,10,1500,1,1', 'INFY,INE009A01021,2025-01-03,NSE,EQ,EQ,sell,false,10,1600,1,1'],
      growwOrders: ['Stock name,Symbol,ISIN,Type,Quantity,Value,Exchange,Execution date and time,Order status', 'INFOSYS,INFY,INE009A01021,BUY,10,15000,NSE,1,Executed', 'INFOSYS,INFY,INE009A01021,SELL,10,16000,NSE,1,Executed'],
      webullOrders: ['Name,Symbol,Side,Status,Filled,Total Qty,Price,Avg Price,Placed Time', 'x,AAPL,Buy,Filled,10,10,1,100,1', 'x,AAPL,Sell,Filled,10,10,1,120,1'],
      webullBuysOnly: ['Name,Symbol,Side,Status,Filled,Total Qty,Price,Avg Price,Placed Time', 'x,AAPL,Buy,Filled,10,10,1,100,1', 'x,AAPL,Buy,Cancelled,0,10,1,,1'],
      letters: ['Symbol,B/S,Qty,Avg Price', 'AAPL,B,1,2', 'AAPL,S,1,2'],
      orderType: ['Symbol,Order Type,Qty,Avg Price', 'AAPL,Market Sell,1,2'],
      transaction: ['Symbol,Transaction,Qty,Avg Price', 'AAPL,SOLD,1,2'],
      secondColumn: ['Symbol,Type,Side,Qty,Avg Price', 'AAPL,Equity,SELL,1,2'],
    };
    for (const [name, rows] of Object.entries(files)) {
      const r = lines(...rows);
      assert.strictEqual(r.kind, 'unsupported', name);
      assert.match((r as { message: string }).message, /transactions/, name);
    }
  });

  it('but holdings with a Side or Type column are not', () => {
    assert.strictEqual(lines('Symbol,Side,Qty,Avg Price', 'AAPL,Long,1,2', 'TSLA,Short,1,2').kind, 'columns');
    assert.strictEqual(lines('Symbol,Type,Qty,Avg Price', 'AAPL,S,1,2', 'TSLA,Stock,1,2').kind, 'columns');
    const rows = readImportFile('x.csv', Buffer.from('Symbol,Side,Qty,Avg Price\nAAPL,Long,1,2\nTSLA,Short,1,2'));
    const file = applyColumns(rows, guessColumns(rows));
    assert.deepStrictEqual([held(file), left(file)], [[['AAPL', 1, 2]], ['TSLA: short']]);
  });
});

describe('Interactive Brokers without a column that says what a row is', () => {
  const flex = (...rows: string[]): ParsedFile => parsed(lines('CurrencyPrimary,AssetClass,Symbol,Position,CostBasisPrice,CostBasisMoney', ...rows));
  const statement = (titles: string, ...rows: string[]): ParsedFile => parsed(lines('Statement,Header,Field Name,Field Value', `Open Positions,Header,${titles}`, ...rows.map((row) => `Open Positions,Data,${row}`)));

  it('leaves out every symbol that is there more than once: a total and one lot look like two equal lots', () => {
    for (const rows of [['USD,STK,ADBE,50,100,5000', 'USD,STK,ADBE,50,100,5000'], ['USD,STK,ADBE,10,100,1000', 'USD,STK,ADBE,5,100,500', 'USD,STK,ADBE,5,100,500'], ['USD,STK,ADBE,4,300,1200', 'USD,STK,ADBE,6,383.33,2300']]) {
      const file = flex(...rows, 'USD,STK,ORCL,2,100,200');
      assert.deepStrictEqual([held(file), left(file)], [[['ORCL', 2, 100]], ['ADBE: unreadable']], rows.join());
      assert.match(file.notes.join(), /more than once/);
    }
    const file = statement('Asset Category,Currency,Symbol,Quantity,Cost Price,Cost Basis', 'Stocks,USD,ADBE,50,100,5000', 'Stocks,USD,ADBE,50,100,5000');
    assert.deepStrictEqual([held(file), left(file)], [[], ['ADBE: unreadable']]);
  });

  it('with that column, counts only summaries and lots', () => {
    const titles = 'CurrencyPrimary,AssetClass,Symbol,Position,CostBasisPrice,CostBasisMoney,LevelOfDetail';
    const file = parsed(lines(titles, 'USD,STK,ADBE,10,100,1000,SUMMARY', 'USD,STK,ADBE,5,100,500,CLOSED_LOT', 'USD,STK,ADBE,10,100,1000,SubTotal', 'USD,STK,ORCL,3,10,30,LOT', 'USD,STK,ORCL,4,10,40,LOT', 'USD,STK,ORCL,7,10,70,Total', 'USD,STK,IBM,7,10,70,CLOSED_LOT'));
    assert.deepStrictEqual([held(file), left(file)], [[['ADBE', 10, 100], ['ORCL', 7, 10]], []]);
    const other = statement('DataDiscriminator,Asset Category,Currency,Symbol,Quantity,Cost Price,Cost Basis', 'Summary,Stocks,USD,ADBE,10,100,1000', 'Total,Stocks,USD,ADBE,10,100,1000', 'ClosedLot,Stocks,USD,ADBE,2,100,200');
    assert.deepStrictEqual(held(other), [['ADBE', 10, 100]]);
  });

  it('does not add up rows of which one does not say what it is', () => {
    const file = parsed(lines('CurrencyPrimary,AssetClass,Symbol,Position,CostBasisPrice,CostBasisMoney,LevelOfDetail', 'USD,STK,ADBE,10,100,1000,SUMMARY', 'USD,STK,ADBE,5,100,500,'));
    assert.deepStrictEqual([held(file), left(file)], [[], ['ADBE: unreadable']]);
  });

  it('tells accounts apart by number, name and currency', () => {
    const file = parsed(lines('CurrencyPrimary,AssetClass,Symbol,Position,CostBasisPrice,CostBasisMoney,AccountAlias', 'USD,STK,ADBE,1,100,100,One', 'USD,STK,ADBE,2,100,200,Two', 'INR,STK,ADBE,3,100,300,One'));
    assert.deepStrictEqual(file.holdings.map((h) => [h.market, h.quantity, h.account]), [['US', 1, 'One'], ['US', 2, 'Two'], ['NSE', 3, 'One']]);
  });
});

describe('rows and files at the edges', () => {
  it('skips the titles where they come again, in every format', () => {
    for (const [name, sample] of Object.entries(SAMPLES)) {
      const before = interpret(sample);
      if (before.kind !== 'parsed') continue;
      const repeated = sheetsOf(sample).map((sheet) => {
        for (let n = 1; n <= sheet.rows.length; n++) {
          if (!FORMATS.some((f) => f.read([{ ...sheet, rows: sheet.rows.slice(0, n) }]))) continue;
          return { ...sheet, rows: [...sheet.rows.slice(0, n + 1), sheet.rows[n - 1], ...sheet.rows.slice(n + 1)] };
        }
        return sheet;
      });
      assert.deepStrictEqual(interpretSheets(repeated, sample.fileName), before, name);
    }
  });

  it('refuses amounts that no holding can have', () => {
    const file = parsed(lines('Symbol,Quantity,Price Paid $,Value $', 'AAA,2000000000000,1,1', 'BBB,1,2000000000000,1'));
    assert.deepStrictEqual([held(file), left(file)], [[], ['AAA: unreadable', 'BBB: no-price']]);
  });

  it('refuses a total that is more than a quarter above or below the price, beyond rounding', () => {
    const row = (symbol: string, quantity: string, average: string, total: string): string => `X1,Individual,${symbol},NAME,${quantity},,,,,,,,,${total},${average},Cash,`;
    const file = parsed(lines(FIDELITY_HEADER, row('A', '20', '$100', '$1600'), row('B', '20', '$100', '$1400'), row('C', '20', '$100', '$2500'), row('D', '20', '$100', '$2800'), row('E', '0.0001', '$150', '$0.02'), row('F', '0.0001', '$150', '$5.00')));
    assert.deepStrictEqual(file.holdings.map((h) => [h.symbol, h.buyPrice]), [['A', 100], ['C', 100], ['E', 150]]);
    assert.deepStrictEqual(left(file), ['B: unreadable', 'D: unreadable', 'F: unreadable']);
  });

  it('knows no buy date when one of the lots has none', () => {
    const file = parsed(lines('SYMBOL,ACQ DT,QTY,WASH SALE INDICATOR,COST BASIS', 'VOO,2025-03-10,1,N,450', 'VOO,,3,N,1050'));
    assert.deepStrictEqual(held(file), [['VOO', 4, 375]]);
  });

  it('keeps a coin apart from the fund with the same ticker', () => {
    const file = parsed(lines('Symbol,Name,Quantity,Avg. Price,Cost Basis,Unrealized Gain ($)', 'BTC,Bitcoin,1,90000,90000,0', 'BTC,GRAYSCALE BITCOIN MINI TRUST,10,40,400,0'));
    assert.deepStrictEqual(file.holdings.map((h) => [h.symbol, h.market, h.quantity]), [['BTC', 'CRYPTO', 1], ['BTC', 'US', 10]]);
  });

  it('takes shares of CASH for the bank, and a bond by its type', () => {
    const file = parsed(lines('"Individual ...761",,,,', 'Symbol,Description,Quantity,Cost Basis,Ratings,Security Type', 'CASH,PATHWARD FINANCIAL,10,$500,B,Equity', 'XYZ,INVENTED 2030,10,$500,B,Fixed Income'));
    assert.deepStrictEqual([held(file), left(file)], [[['CASH', 10, 50, '…761 Individual']], ['INVENTED 2030: bond']]);
  });

  it('tastytrade: an account that is a name is the label', () => {
    const header = 'Account,Symbol,Type,Quantity,Exp Date,DTE,Strike Price,Call/Put,Trade Price';
    const file = parsed(lines(header, 'Roth IRA,F,STOCK,10,,,,,12', 'Individual,F,STOCK,20,,,,,11', '5WT98761,F,STOCK,1,,,,,10'));
    assert.deepStrictEqual(file.holdings.map((h) => [h.account, h.quantity]), [['Roth IRA', 10], ['Individual', 20], ['…8761', 1]]);
  });

  it('takes IN9 ISINs for shares', () => {
    const file = parsed(lines('Stock Symbol,Company Name,ISIN Code,Quantity,Average Cost Price', 'x,INVENTED DVR,IN9155A01020,10,200', 'y,GOVERNMENT LOAN,IN0020210061,4,4700'));
    assert.deepStrictEqual([held(file), left(file)], [[['IN9155A01020', 10, 200]], ['GOVERNMENT LOAN: bond']]);
  });

  it('does not take a sheet someone made for a broker file', () => {
    assert.strictEqual(lines('Instrument,Qty,Avg Cost,LTP', 'AAPL,10,150,240').kind, 'columns');
    assert.strictEqual(lines('Instrument,Qty,Avg Cost,Cur. val', 'AAPL,10,150,2400').kind, 'columns');
    assert.strictEqual(lines('Symbol,Quantity,Price Paid,Value $,Currency', 'ASML,10,150,240,EUR').kind, 'columns');
    assert.strictEqual(lines('Instrument,Qty,Avg cost,Cur. val,Day chg.', 'INFY,10,150,2400,1').kind, 'parsed');
  });

  it('Fidelity without account numbers: says that equal names are one account', () => {
    const file = parsed(lines(FIDELITY_HEADER.replace('Account Number,', ''), 'Individual,NVDA,NVIDIA,4,$150.00,$0,$600.00,$0,0%,$0,0%,100%,$400.00,$100.00,Cash,'));
    assert.deepStrictEqual(file.notes, ['This file has no account numbers, so accounts with the same name are shown as one.']);
    assert.deepStrictEqual(parsed(interpret(SAMPLES.fidelity)).notes, []);
  });

  it('Interactive Brokers: coins in dollars only', () => {
    const file = parsed(lines('CurrencyPrimary,AssetClass,Symbol,Position,CostBasisPrice,CostBasisMoney', 'USD,CRYPTO,BTC,0.5,50000,25000', 'INR,CRYPTO,ETH,1,2,2'));
    assert.deepStrictEqual([file.holdings.map((h) => [h.symbol, h.market]), left(file)], [[['BTC', 'CRYPTO']], ['ETH: other-market']]);
  });

  it('Interactive Brokers: stops where the next section of a Flex file starts', () => {
    const file = parsed(lines('CurrencyPrimary,AssetClass,Symbol,Position,CostBasisPrice,CostBasisMoney', 'USD,STK,ADBE,10,350,3500', 'CurrencyPrimary,AssetClass,Symbol,TradeDate,Quantity,TradePrice', 'USD,STK,ORCL,20250102,5,100'));
    assert.deepStrictEqual([held(file), left(file)], [[['ADBE', 10, 350]], []]);
  });
});

describe('US rows and titles', () => {
  it('takes money market funds for cash without the two stars too, and no number for a ticker', () => {
    const file = parsed(lines('"Individual ...761",,,,', 'Symbol,Description,Quantity,Cost Basis,Ratings,Security Type', 'SWVXX,SCHWAB VALUE ADVANTAGE,100,$100,B,Mutual Fund', 'A12345,SOMETHING,1,$5,B,Equity'));
    assert.deepStrictEqual([held(file), left(file)], [[], ['SWVXX: cash', 'SOMETHING: unreadable']]);
  });

  it('Schwab: takes a new account from its title, also without new column titles', () => {
    const file = parsed(lines('"Individual ...761",,,,', 'Symbol,Description,Quantity,Cost Basis,Ratings,Security Type', 'KO,x,1,$5,B,Equity', 'Roth IRA ...222', 'KO,x,2,$10,B,Equity'));
    assert.deepStrictEqual(file.holdings.map((h) => [h.account, h.quantity]), [['…761 Individual', 1], ['…222 Roth IRA', 2]]);
  });
});

describe('rows that must not vanish or be taken for something else', () => {
  it('lists a row with a quantity and no symbol or name, and drops an empty one', () => {
    const schwab = parsed(lines('"Individual ...761",,,,', 'Symbol,Description,Quantity,Cost Basis,Ratings,Security Type', 'KO,x,1,$5,B,Equity', ',,5,$200.00,B,Equity', ',,,$200.00,B,Equity'));
    assert.deepStrictEqual([held(schwab).length, left(schwab)], [1, ['Row without a name: unreadable']]);
    const m1 = parsed(lines('SYMBOL,ACQ DT,QTY,WASH SALE INDICATOR,COST BASIS', 'VOO,2025-01-02,1,N,450', ',2025-01-02,10,N,250'));
    assert.deepStrictEqual(left(m1), ['Row without a name: unreadable']);
    const kite = parsed(lines('Instrument,Qty.,Avg. cost,LTP,Cur. val,Day chg.', 'INFY,1,1400,1,1,1', ',50,100,1,1,1', ',,100,1,1,1', 'NA,0,0,0,0,0'));
    assert.deepStrictEqual([held(kite), left(kite)], [[['INFY', 1, 1400]], ['Row without a name: unreadable']]);
  });

  it('Zerodha Console: an available quantity that is no number makes the row unreadable, also with pledged shares', () => {
    for (const available of ['N/A', '--', 'x']) {
      const file = parsed(lines('Symbol,ISIN,Quantity Available,Quantity Pledged (Margin),Quantity Pledged (Loan),Average Price', `INFY,INE009A01021,${available},40,0,1400`, 'TCS,INE467B01029,,40,0,100'));
      assert.deepStrictEqual([held(file), left(file)], [[['TCS', 40, 100]], ['INFY: unreadable']], available);
    }
  });

  it('does not take a sheet without descriptions for a Schwab file', () => {
    assert.strictEqual(lines('Symbol,Quantity,Cost Basis,Security Type,Ratings', 'AAPL,10,150,Equity,A').kind, 'columns');
  });

  it('E*TRADE: a Ccy column is a currency column', () => {
    assert.strictEqual(lines('Symbol,Quantity,Price Paid $,Value $,Ccy', 'RY,1,100,100,CAD').kind, 'columns');
  });

  it('reads a cell of 100,000 asterisks in no time', () => {
    const long = `${'*'.repeat(100_000)}a`;
    const started = Date.now();
    lines('"Individual ...761",,,,', 'Symbol,Description,Quantity,Cost Basis,Ratings,Security Type', `${long},x,1,$5,B,Equity`);
    lines('Instrument,Qty.,Avg. cost,LTP,Cur. val,Day chg.', `${long},1,1400,1,1,1`, `${'#'.repeat(100_000)}a,1,1400,1,1,1`);
    lines('SYMBOL,ACQ DT,QTY,WASH SALE INDICATOR,COST BASIS', `${long},2025-01-02,1,N,450`);
    lines(FIDELITY_HEADER, `X1,Individual,${long},NAME,1,,,,,,,,,10,10,Cash,`);
    assert.ok(Date.now() - started < 1500, `${Date.now() - started} ms`);
  });
});

describe('sales that must not be taken for holdings', () => {
  const kindOf = (...rows: string[]): string => lines(...rows).kind;

  it('knows more words for a sale', () => {
    for (const [title, buy, sell] of [['Direction', 'Buy', 'Sell'], ['Direction', 'B', 'S'], ['Transaction Type', 'Purchase', 'Sale'], ['Type', 'Purchase', 'Sales'], ['Action', 'Buy', 'Redemption'], ['Action', 'Invest', 'Redeem'], ['Type', 'x', 'Redeemed'], ['Side', 'buy', 'SELL_SHORT'], ['Side', 'buy', 'sell_close'], ['Transaction Type', 'P', 'S']]) {
      assert.strictEqual(kindOf(`Symbol,${title},Quantity,Avg Price`, `AAPL,${buy},10,180`, `AAPL,${sell},10,190`), 'unsupported', `${title} ${sell}`);
    }
    for (const title of ['Side', 'Direction']) assert.strictEqual(kindOf(`Symbol,${title},Quantity,Avg Price`, 'AAPL,Long,10,180', 'MSFT,Short,10,190'), 'columns', title);
  });

  it('knows a list of sold lots and a profit and loss report by their columns', () => {
    for (const [title, value] of [['Sell Date', '2025-01-01'], ['Sale Date', '01/05/2025'], ['Date Sold', '01/05/2025'], ['Exit Date', '2025-01-01'], ['Close Date', '2025-01-01'], ['Closed Date', '01/05/2025'], ['Sell Price', '190'], ['Sales Price', '950'], ['Sold Price', '190'], ['Exit Price', '190'], ['Sell Value', '15000'], ['Sale Value', '1'], ['Sell Amount', '1'], ['Sale Proceeds', '950'], ['Proceeds (USD)', '950'], ['Date of Disposition', '2025-01-01']]) {
      assert.strictEqual(kindOf(`Symbol,Quantity,Buy Price,${title}`, 'AAPL,10,180,', `MSFT,10,190,${value}`), 'unsupported', title);
    }
  });

  it('does not take market prices or empty columns for sales', () => {
    for (const title of ['Close', 'Closing Price', 'Close Price', 'Previous Close', 'Prev. Closing Price', 'Closing Value', 'Sell', 'Sell Qty Limit', 'Market Value']) {
      assert.strictEqual(kindOf(`Symbol,Quantity,Avg Price,${title}`, 'AAPL,10,180,190'), 'columns', title);
    }
    assert.strictEqual(kindOf('Symbol,Quantity,Avg Price,Sell,Sell Value,Exit Date', 'AAPL,10,180,,0.00,--', 'MSFT,10,180,,0,'), 'columns');
  });
});

describe('corners of the broker formats', () => {
  it('IBKR: the same symbol in two accounts is two positions', () => {
    const file = parsed(lines('ClientAccountID,CurrencyPrimary,AssetClass,Symbol,Position,CostBasisPrice,CostBasisMoney', 'U1111111,USD,STK,ADBE,1,100,100', 'U2222222,USD,STK,ADBE,2,100,200'));
    assert.deepStrictEqual(file.holdings.map((h) => [h.account, h.quantity]), [['…1111', 1], ['…2222', 2]]);
  });

  it('IBKR statement: does not trust the numbers of a shifted row', () => {
    const file = parsed(lines('Statement,Header,Field Name,Field Value', 'Open Positions,Header,Asset Category,Currency,Symbol,Quantity,Cost Price,Cost Basis', 'Open Positions,Data,Stocks,USD,ADBE,1,1,000.00,1000', 'Open Positions,Data,Stocks,USD,IBM,1,100,100'));
    assert.deepStrictEqual([held(file).length, left(file)], [1, ['ADBE: unreadable']]);
  });

  it('refuses a total that is a dollar a share more than the price allows', () => {
    const row = (total: string): ParsedFile => parsed(lines('"Individual ...761",,,,', FIDELITY_HEADER, `X1,Individual,NVDA,NVIDIA,10,,,,,,,,,${total},$2.00,Cash,`));
    assert.deepStrictEqual(left(row('$25.00')), []);
    assert.deepStrictEqual(left(row('$27.50')), ['NVDA: unreadable']);
    // A total in cents says little about the price of a thousandth of a share.
    const tiny = parsed(lines('"Individual ...761",,,,', FIDELITY_HEADER, 'X1,Individual,NVDA,NVIDIA,0.001,,,,,,,,,$0.14,$100.00,Cash,'));
    assert.deepStrictEqual(left(tiny), []);
  });
});

describe('Interactive Brokers: levels of a row', () => {
  const flex = (...rows: string[]): ParsedFile => parsed(lines('CurrencyPrimary,AssetClass,Symbol,Position,CostBasisPrice,CostBasisMoney,LevelOfDetail', ...rows.map((row) => `USD,STK,${row}`)));

  it('ignores the levels that are not about what is held now, however they are written', () => {
    const others = ['CLOSED_LOT', 'closed lot', 'ClosedLot', 'WASH_SALE', 'Wash Sale', 'SUBTOTAL', 'Sub_Total', 'TOTAL', 'ORDER', 'Execution', 'TRADE', 'SYMBOL_SUMMARY', 'Asset Summary'];
    const file = flex('ADBE,3,10,30,LOT', ...others.map((level) => `ADBE,9,10,90,${level}`), ...others.map((level, i) => `X${String.fromCharCode(65 + i)},9,10,90,${level}`));
    assert.deepStrictEqual([held(file), left(file), file.notes], [[['ADBE', 3, 10]], [], []]);
  });

  it('leaves a symbol out when a level it does not know could be part of it', () => {
    const file = flex('ORCL,3,10,30,LOT', 'ORCL,2,10,20,0', 'IBM,7,10,70,Zusammen', 'ADBE,10,100,1000,SUMMARY', 'ADBE,4,100,400,0', 'KO,1,10,10,LOT');
    assert.deepStrictEqual(held(file), [['ADBE', 10, 100], ['KO', 1, 10]]);
    assert.deepStrictEqual(left(file), ['ORCL: unreadable', 'IBM: unreadable']);
    assert.deepStrictEqual(file.notes, ['Some rows in this file do not say clearly what they are, so their symbols were left out.']);
  });
});

describe('more titles of sales and trades', () => {
  const kindOf = (...rows: string[]): string => lines(...rows).kind;

  it('knows more titles that only a list of sales has', () => {
    const titles = ['Avg Sell Price', 'Average Sell Price', 'Sell Avg Price', 'Selling Price', 'Sell Rate', 'Sell Amt', 'Sell Qty', 'Sold Qty', 'Sold Quantity', 'Sell Dt', 'Sold On', 'Sell Date (IST)', 'Closing Date', 'Date Closed', 'Disposal Date', 'Total Proceeds', 'Net Proceeds'];
    for (const title of titles) {
      assert.strictEqual(kindOf(`Symbol,Quantity,Avg Price,${title}`, 'AAPL,10,180,', 'MSFT,10,190,5'), 'unsupported', title);
      assert.strictEqual(kindOf(`Symbol,Quantity,Avg Price,${title}`, 'AAPL,10,180,0', 'MSFT,10,190,NA', 'IBM,1,1,N/A', 'KO,1,1,0.00', 'F,1,1,--', 'T,1,1,'), 'columns', `empty ${title}`);
    }
  });

  it('knows more titles of a column that says what was done', () => {
    for (const title of ['Txn Type', 'Deal Type', 'Trade Action', 'Txn']) assert.strictEqual(kindOf(`Symbol,${title},Quantity,Avg Price`, 'AAPL,Buy,10,180', 'AAPL,Sell,10,190'), 'unsupported', title);
  });

  it('takes a Direction column that holds only S for sales', () => {
    assert.strictEqual(kindOf('Symbol,Direction,Quantity,Avg Price', 'AAPL,S,10,190'), 'unsupported');
  });
});
