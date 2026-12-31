import * as assert from 'assert';
import { buildImportModel, ImportModel } from '../../src/panel/importModel';
import { SUPPORTED_BROKERS } from '../../src/import/interpret';
import { Holding } from '../../src/types';
import { FidelityRow, fidelityFile, held, picked, PLAIN, SessionHarness, sessionHarness, unknownFile } from '../importSetup';
import { SAMPLES } from '../importSamples';
import { buildXlsx } from '../xlsxBuilder';

const model = (h: SessionHarness, hideAmounts = false): ImportModel => buildImportModel(h.session, { hideAmounts });

async function review(holdings: Holding[], rows: FidelityRow[] = [['Individual', 'AAPL', 2, 100]], answers: Record<string, string> = {}): Promise<SessionHarness> {
  const h = sessionHarness(holdings);
  h.lookups.answers = answers;
  await h.choose(fidelityFile(rows));
  assert.strictEqual(h.step(), 'review');
  return h;
}

async function columns(lines: string[], fileName?: string): Promise<SessionHarness> {
  const h = sessionHarness();
  await h.choose(unknownFile(lines, fileName));
  assert.strictEqual(h.step(), 'columns');
  return h;
}

const rowsOf = (n: number): FidelityRow[] => Array.from({ length: n }, (_, i) => ['Individual', `Z${'ABCDEFGHIJ'[Math.floor(i / 10)]}${'ABCDEFGHIJ'[i % 10]}`, 1, 10]);
/** As an earlier import of a file with the account number X00012345 stored them. */
const fidelity = (n: number, account = 'Individual'): Holding[] => Array.from({ length: n }, (_, i) => held(`f${account}${i}`, 'NVDA', 'Fidelity', `…2345 ${account}`));
const texts = (cells: Array<{ text: string }>) => cells.map((c) => c.text);

describe('buildImportModel: the start', () => {
  it('says what happens to the file and lists the supported brokers', () => {
    const m = model(sessionHarness());
    assert.deepStrictEqual([m.step, m.title, m.choose, m.error, m.leaving, m.reading], ['start', 'Import holdings', 'Choose file', undefined, false, false]);
    assert.strictEqual(m.intro, 'Choose the file you exported from your broker. The file itself is not sent anywhere: only symbols and ISINs are, to look up prices.');
    assert.strictEqual(m.brokers, SUPPORTED_BROKERS);
  });

  it('never names the file, which can hold an account number', async () => {
    const h = sessionHarness();
    await h.choose(picked('Account-987654321.pdf', '%PDF-1.4'));
    assert.ok(model(h).error);
    assert.ok(!JSON.stringify(model(h)).includes('987654321'));
  });

  it('shows the progress of the check in words and numbers', async () => {
    const h = sessionHarness();
    h.lookups.hold();
    await h.choose(fidelityFile([['Individual', 'AAPL', 1, 1]]));
    assert.deepStrictEqual(model(h).progress, { done: 0, total: 1, text: 'Checking 0 of 1 symbol' });
    const many = sessionHarness();
    many.lookups.hold();
    await many.choose(fidelityFile(rowsOf(12)));
    assert.strictEqual(model(many).progress?.text, 'Checking 0 of 12 symbols');
  });
});

describe('buildImportModel: the columns', () => {
  it('lists the titles, the fields and the first rows of the chosen columns', async () => {
    const h = await columns(PLAIN);
    const c = model(h).columns!;
    assert.deepStrictEqual(c.titles.map((t) => t.label), ['Ticker', 'Units', 'Average price', 'Bought', 'Acct']);
    assert.deepStrictEqual(c.fields.map((f) => [f.field, f.value]), [['symbol', 0], ['isin', undefined], ['quantity', 1], ['price', 2], ['totalCost', undefined], ['date', undefined], ['account', undefined]]);
    assert.deepStrictEqual(c.preview.columns.map((x) => x.label), ['Symbol', 'Quantity', 'Purchase price per share']);
    assert.deepStrictEqual(c.preview.rows.map(texts), [['AAPL', '10', '$150.50'], ['MSFT', '3', '$300.00']]);
    assert.deepStrictEqual([c.sheets, c.headerRow, c.broker, c.problem], [undefined, undefined, '', 'Enter the name of your broker.']);
    assert.strictEqual(c.market.hint, 'Prices are read as US dollars ($).');
    await h.act({ action: 'market', market: 'NSE' });
    assert.strictEqual(model(h).columns!.market.hint, 'Prices are read as rupees (₹).');
    assert.strictEqual(model(h).columns!.preview.rows[0][2].text, '₹150.50');
  });

  it('shows at most three rows, and says when a number is not one', async () => {
    const h = await columns(['Ticker,Units,Average price', 'A,abc,1', 'B,2,2', 'C,3,3', 'D,4,4']);
    const rows = model(h).columns!.preview.rows;
    assert.strictEqual(rows.length, 3);
    assert.deepStrictEqual(rows[0][1], { text: 'abc (not a number)', tone: 'loss' });
  });

  it('hides the amounts, but not the symbols', async () => {
    const h = await columns(PLAIN);
    const rows = model(h, true).columns!.preview.rows;
    assert.deepStrictEqual(rows.map(texts), [['AAPL', 'hidden', 'hidden'], ['MSFT', 'hidden', 'hidden']]);
    assert.ok(!JSON.stringify(model(h, true)).includes('150.5'));
  });

  it('cuts account numbers in titles and values to their last digits', async () => {
    const h = await columns(['Ticker,Units,Average price,Account 123456789,Ref 9876-5432-1000', 'AAPL,1,2,X12-345678,1111 2222 3333']);
    assert.deepStrictEqual(model(h).columns!.titles.map((t) => t.label).slice(3), ['Account …6789', 'Ref …1000']);
    await h.act({ action: 'column', field: 'account', column: 3 });
    assert.strictEqual(model(h).columns!.preview.rows[0][3].text, 'X…5678');
    // The wrong column chosen for something else is masked too.
    for (const field of ['symbol', 'date'] as const) {
      await h.act({ action: 'column', field, column: 4 });
      const m = JSON.stringify(model(h));
      for (const secret of ['1111 2222', '111122223333', '123456789', '9876-5432', '345678']) assert.ok(!m.includes(secret), `${secret} as ${field}`);
    }
  });

  it('does not take an ISIN or a BSE number for an account number', async () => {
    const h = await columns(['ISIN,Ticker,Units,Average price,Bought', 'INE002A01018,500325,1,2,2024-03-05']);
    await h.act({ action: 'column', field: 'isin', column: 0 });
    await h.act({ action: 'column', field: 'symbol', column: 1 });
    await h.act({ action: 'column', field: 'date', column: 4 });
    const p = model(h).columns!.preview;
    assert.deepStrictEqual(p.columns.map((c) => c.label), ['Symbol', 'ISIN', 'Quantity', 'Purchase price per share', 'Purchase date']);
    assert.deepStrictEqual(texts(p.rows[0]), ['500325', 'INE002A01018', '1', '₹2.00', '2024-03-05']);
  });

  it('numbers the columns of a file without titles and shows all of them', async () => {
    const h = await columns(['AAPL,10,150.25,123456789', 'MSFT,4,310,123456789']);
    await h.act({ action: 'headerRow', row: -1 });
    let c = model(h).columns!;
    assert.deepStrictEqual(c.titles.map((t) => t.label), ['Column 1', 'Column 2', 'Column 3', 'Column 4']);
    assert.strictEqual(c.headerRow!.options[0].label, 'There are no titles');
    assert.deepStrictEqual(c.preview.columns.map((x) => x.label), ['Column 1', 'Column 2', 'Column 3', 'Column 4']);
    assert.deepStrictEqual(c.preview.rows.map(texts), [['AAPL', '10', '150.25', '…6789'], ['MSFT', '4', '310', '…6789']]);
    await h.act({ action: 'column', field: 'quantity', column: 1 });
    c = model(h).columns!;
    assert.strictEqual(c.preview.columns[1].label, 'Column 2: Quantity');
    assert.deepStrictEqual(model(h, true).columns!.preview.rows.map(texts), [['AAPL', 'hidden', 'hidden', 'hidden'], ['MSFT', 'hidden', 'hidden', 'hidden']]);
  });

  it('hides amounts that stand where titles were guessed', async () => {
    const h = await columns(['AAPL,10,150.25', 'MSFT,4,310']);
    await h.act({ action: 'headerRow', row: 0 });
    assert.ok(JSON.stringify(model(h).columns!.titles).includes('150.25'));
    assert.deepStrictEqual(model(h, true).columns!.titles.map((t) => t.label), ['AAPL', 'Column 2', 'Column 3']);
  });

  it('keeps titles and row labels readable, and cuts account numbers out of them', async () => {
    const h = await columns(['Positions as of 12/31/2026 for account 1234-5678,,', 'Value as of 12/31/2026,NVDA Jan 16 2026 150 Call,Acct X12345678', 'a,b,c']);
    await h.act({ action: 'headerRow', row: 1 });
    const c = model(h).columns!;
    assert.deepStrictEqual(c.titles.map((t) => t.label), ['Value as of 12/31/2026', 'NVDA Jan 16 2026 150 Call', 'Acct …5678']);
    assert.deepStrictEqual(c.headerRow!.options.slice(1, 3).map((o) => o.label), [
      'Row 1: Positions as of 12/31/2026 for account …5678',
      'Row 2: Value as of 12/31/2026, NVDA Jan 16 2026 150 Call, Acct …5678',
    ]);
    assert.ok(!JSON.stringify(model(h)).includes('1234-5678') && !JSON.stringify(model(h)).includes('12345678'));
  });

  it('masks the label of a row that is left out, but not an ISIN', async () => {
    const h = sessionHarness();
    // An Indian symbol can have digits, so a tax number passes as one and is only then not found.
    h.lookups.answers = { ABCDE1234F: 'missing', ABCDE5678F: 'missing' };
    await h.choose(unknownFile(['ISIN,Ticker,Units,Average price', ',ABCDE1234F,1,2', ',ABCDE 5678 F,1,2', 'DE0005140008,,1,2', ',AAPL,1,2']));
    await h.act({ action: 'broker', text: 'B' });
    await h.act({ action: 'market', market: 'NSE' });
    await h.act({ action: 'continue' });
    const labels = model(h).review!.leftOut.map((x) => x.label);
    assert.ok(labels.includes('…1234') && labels.includes('DE0005140008'), labels.join(', '));
    assert.ok(!labels.join().includes('ABCDE1234F'));
  });

  it('hides every amount, in whichever field it was chosen', async () => {
    const h = await columns(['Ticker,Units,Average price,Total,Note', '150.25,3,2,"$1,234.50",about $99.75 each']);
    await h.act({ action: 'column', field: 'symbol', column: 0 });
    await h.act({ action: 'column', field: 'account', column: 3 });
    await h.act({ action: 'column', field: 'date', column: 4 });
    const json = JSON.stringify(model(h, true).columns!.preview);
    for (const amount of ['150.25', '1,234', '1234', '99.75']) assert.ok(!json.includes(amount), amount);
    assert.ok(JSON.stringify(model(h).columns!.preview).includes('150.25'), 'shown when amounts are');
  });

  it('hides amounts in a file without titles and in the title rows offered', async () => {
    const h = await columns(['"Total account value $12,345.67",,', 'AAPL,10,150.25', 'MSFT,4,"1,310.00"', 'x,"Cost ₹ 5,000",y']);
    await h.act({ action: 'headerRow', row: -1 });
    const json = JSON.stringify(model(h, true));
    for (const amount of ['12,345', '12345', '2345', '150.25', '1,310', '5,000', '5000']) assert.ok(!json.includes(amount), amount);
    assert.ok(model(h, true).columns!.headerRow!.options.some((o) => o.label === 'Row 1: Total account value hidden'));
    assert.ok(model(h).columns!.headerRow!.options.some((o) => o.label === 'Row 1: Total account value $12,345.67'), 'shown when amounts are');
  });

  it('masks a cell that is only a long number in a file without titles', async () => {
    const h = await columns(['123456789.0,"12,345,678,901",+919876543210,1234567,25000000.50,1234567.0']);
    await h.act({ action: 'headerRow', row: -1 });
    const cells = () => texts(model(h).columns!.preview.rows[0]);
    assert.deepStrictEqual(cells(), ['…6789', '…8901', '…3210', '…4567', '25000000.50', '1234567.0']);
    await h.act({ action: 'column', field: 'quantity', column: 0 });
    assert.ok(!JSON.stringify(model(h).columns!.preview).replace(/\D/g, '').includes('123456789'));
  });

  it('masks the value of the "(not a number)" text and of a chosen account column', async () => {
    const h = await columns(['Ticker,Units,Average price,Ref', 'AAPL,AB 1234 5678 9012,2,3']);
    await h.act({ action: 'column', field: 'quantity', column: 1 });
    assert.strictEqual(model(h).columns!.preview.rows[0][1].text, 'AB …9012 (not a number)');
  });

  it('adds the most common reason when nothing can be read', async () => {
    const h = await columns(['Ticker,Units,Average price', 'AAPL,1,', 'MSFT,1,']);
    await h.act({ action: 'broker', text: 'B' });
    await h.act({ action: 'continue' });
    assert.strictEqual(model(h).error, 'With these columns, no row can be read as a holding. Check your choices. Most common reason: no purchase price.');
  });

  it('offers the worksheets with data, without account numbers in their names', async () => {
    const h = sessionHarness();
    const rows = [['Ticker', 'Units', 'Average price'], ['AAPL', 1, 2]];
    await h.choose(picked('b.xlsx', buildXlsx([{ name: 'Acct 1234-5678', rows }, { name: 'Empty', rows: [] }, { name: 'Second', rows }])));
    const c = model(h).columns!;
    assert.deepStrictEqual(c.sheets, { value: 0, options: [{ value: 0, label: 'Acct …5678' }, { value: 2, label: 'Second' }] });
  });
});

describe('buildImportModel: the review', () => {
  it('counts one and many in the heading and on the button', async () => {
    const one = model(await review([]));
    assert.deepStrictEqual([one.title, one.review!.button, one.review!.selected, one.review!.modes, one.review!.mode], ['1 holding from Fidelity', 'Import 1 holding', '1 of 1 selected.', [], 'add']);
    assert.strictEqual(one.intro, 'Read from a CSV file. Nothing is saved until you choose Import.');
    assert.strictEqual(model(sessionHarness()).intro, 'Choose the file you exported from your broker. The file itself is not sent anywhere: only symbols and ISINs are, to look up prices.');
    const two = model(await review([], rowsOf(2)));
    assert.deepStrictEqual([two.title, two.review!.button], ['2 holdings from Fidelity', 'Import 2 holdings']);
  });

  it('says on the button what will be replaced or deleted', async () => {
    const h = await review([...fidelity(1), held('h', 'KO')], rowsOf(2));
    assert.strictEqual(model(h).review!.button, 'Import 2 and replace 1');
    await h.act({ action: 'mode', mode: 'replace-all' });
    assert.strictEqual(model(h).review!.button, 'Import 2 and delete all 2');
    await h.act({ action: 'mode', mode: 'add' });
    assert.strictEqual(model(h).review!.button, 'Import 2 holdings');
    await h.act({ action: 'allRows', on: false });
    const m = model(h).review!;
    assert.deepStrictEqual([m.button, m.canImport, m.selected], ['Import', false, 'Tick at least one holding to import.']);
    const single = await review([held('h', 'KO')], rowsOf(2));
    await single.act({ action: 'mode', mode: 'replace-all' });
    assert.strictEqual(model(single).review!.button, 'Import 2 and delete 1');
    assert.strictEqual(model(single).review!.modes[1].label, 'Delete my 1 holding, which I added by hand');
  });

  it('words the choices about the old holdings with their numbers', async () => {
    const modes = async (holdings: Holding[]) => model(await review(holdings)).review!.modes;
    assert.deepStrictEqual((await modes([held('s', 'KO', 'Schwab'), held('t', 'KO', 'Schwab')])).map((x) => [x.value, x.label]), [['add', 'Add to my holdings'], ['replace-all', 'Delete all 2 holdings']]);
    assert.strictEqual((await modes([held('h', 'KO'), held('s', 'KO', 'Schwab')]))[1].label, 'Delete all 2 holdings, including the one I added by hand');
    assert.strictEqual((await modes([held('h', 'KO'), held('i', 'KO')]))[1].label, 'Delete all 2 holdings, which I added by hand');
    const three = await modes([...fidelity(1), held('h', 'KO'), held('i', 'KO')]);
    assert.deepStrictEqual(three.map((x) => [x.value, x.label, x.hints]), [
      ['replace-broker', 'Replace my 1 Fidelity holding from earlier imports', ['Changes you made to it by hand are lost.']],
      ['replace-all', 'Delete all 3 holdings, including the 2 I added by hand', ['Everything you have now is deleted. Afterwards you have only the rows you import.']],
      ['add', 'Keep everything and add these', ['Your 1 Fidelity holding stays. What is also in this file will be there twice.']],
    ]);
    const many = await modes(fidelity(1200));
    assert.strictEqual(many[0].label, 'Replace my 1,200 Fidelity holdings from earlier imports');
    assert.deepStrictEqual(many[2].hints, ['Your 1,200 Fidelity holdings stay. What is also in this file will be there twice.']);
  });

  it('shows the account only when there is more than one', async () => {
    const one = model(await review([])).review!;
    assert.deepStrictEqual(one.columns.map((c) => c.label), ['Symbol', 'Market', 'Qty', 'Buy price', 'Cost', 'Buy date']);
    assert.strictEqual(one.rows[0].label, 'US:AAPL');
    const two = model(await review([], [['Individual', 'AAPL', 2, 100.5], ['ROTH IRA', 'AAPL', 1, 1]])).review!;
    assert.deepStrictEqual(two.columns.map((c) => c.label), ['Symbol', 'Market', 'Account', 'Qty', 'Buy price', 'Cost', 'Buy date']);
    assert.deepStrictEqual(texts(two.rows[0].cells), ['AAPL', 'US', '…2345 Individual', '2', '$100.50', '$201.00', '--']);
    assert.deepStrictEqual(two.rows.map((r) => [r.row, r.label, r.ticked]), [[0, 'US:AAPL (…2345 Individual)', true], [1, 'US:AAPL (…2345 ROTH IRA)', true]]);
  });

  it('leaves quantity, price and cost out when amounts are hidden', async () => {
    const h = await review([], [['Individual', 'AAPL', 7, 123.45]]);
    const m = model(h, true).review!;
    assert.deepStrictEqual(m.columns.map((c) => c.label), ['Symbol', 'Market', 'Buy date']);
    assert.deepStrictEqual(texts(m.rows[0].cells), ['AAPL', 'US', '--']);
    assert.ok(!JSON.stringify(m).includes('123.45') && !JSON.stringify(m).includes('864'));
  });

  it('puts what cannot be imported in the left out list, with the reason in plain words', async () => {
    const h = sessionHarness();
    h.lookups.answers = { XYZQ: 'missing' };
    await h.choose(picked(SAMPLES.fidelity.fileName, SAMPLES.fidelity.bytes));
    const m = model(h).review!;
    assert.deepStrictEqual(m.leftOut.map((x) => [x.label, x.reason]), [
      ['SPAXX', 'Cash is not tracked.'],
      ['NVDA JUN 18 2026 $200 CALL', 'Options cannot be tracked.'],
      ['UNITED STATES TREAS BILLS ZERO CPN 0.00000% 06/11/2026', 'Bonds cannot be tracked.'],
      ['XYZQ', 'The file has no purchase price for it.'],
    ]);
    const missing = model(await review([], [['Individual', 'AAPL', 1, 1], ['Individual', 'QQQQ', 1, 1]], { QQQQ: 'missing' })).review!;
    assert.deepStrictEqual(missing.leftOut, [{ label: 'QQQQ', account: '…2345 Individual', reason: 'No price found for this symbol.' }]);
    assert.deepStrictEqual([missing.rows.length, missing.button], [1, 'Import 1 holding']);
  });

  it('says so when nothing in the file can be imported, and offers another file', async () => {
    const h = sessionHarness();
    await h.choose(fidelityFile([['Individual', 'SPAXX**', 1, 1]]));
    const m = model(h);
    assert.deepStrictEqual([m.title, m.choose, m.review!.rows, m.review!.leftOut.length], ['Nothing to import from Fidelity', 'Choose another file', [], 1]);
    assert.strictEqual(m.intro, 'Read from a CSV file. None of its rows can be imported. The list below says why.');
  });

  it('points at another name, a name that cannot be compared and an old price', async () => {
    const h = await review([], [['Individual', 'AAPL', 1, 1, 'APPLE INC'], ['Individual', 'MSFT', 1, 1, 'MICROSOFT CORP'], ['Individual', 'KO', 1, 1, 'KO']], { AAPL: 'Bogus Mining Corp.' });
    const [differs, unnamed, symbolAsName] = model(h).review!.rows;
    assert.deepStrictEqual([differs.name, differs.yahoo, differs.hints], ['APPLE INC', undefined, ['Yahoo Finance calls this Bogus Mining Corp. Check that it is the same.']]);
    assert.deepStrictEqual([unnamed.name, unnamed.yahoo, unnamed.hints], ['MICROSOFT CORP', 'Yahoo Finance gave no name to compare.', []]);
    assert.deepStrictEqual([symbolAsName.name, symbolAsName.yahoo], [undefined, undefined]);
    assert.deepStrictEqual(model(h).review!.attention, ['One holding has another name on Yahoo Finance. Check that it is the right one.']);
    const s = h.review();
    s.rows[1].found.priceDay = '2024-07-12';
    assert.deepStrictEqual(model(h).review!.rows[1].hints, ['The last price is from 12 Jul 2024.']);
  });

  it('counts the rows that could not be checked and offers to check them again', async () => {
    const none = model(await review([])).review!;
    assert.deepStrictEqual([none.attention, none.checkAgain], [[], false]);
    const one = model(await review([], rowsOf(2), { ZAA: 'offline' })).review!;
    assert.deepStrictEqual([one.attention, one.checkAgain], [['1 holding could not be checked right now.'], true]);
    assert.deepStrictEqual(one.rows[0].hints, ['Could not be checked right now. You can still import it.']);
    const two = model(await review([], rowsOf(2), { ZAA: 'offline', ZAB: 'offline' })).review!;
    assert.deepStrictEqual(two.attention, ['2 holdings could not be checked right now.']);
  });

  it('imports a row without a buy date that is not possible, and says so', async () => {
    // The parser lets tomorrow through for time zones; a holding cannot be bought then.
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const h = await columns(['Ticker,Units,Average price,Date', `AAPL,1,2,${tomorrow}`]);
    await h.act({ action: 'broker', text: 'B' });
    await h.act({ action: 'continue' });
    const [row] = model(h).review!.rows;
    assert.deepStrictEqual([row.cells.at(-1)!.text, row.hints], ['--', ['Its buy date is not possible, so it is imported without one.']]);
    assert.strictEqual(h.review().rows[0].item!.buyDate, undefined);
  });
});

describe('buildImportModel: when the screen is built anew', () => {
  it('changes `screen` for hidden amounts and other controls, not for ticks or the mode', async () => {
    const h = await review(fidelity(1), rowsOf(2));
    const screen = model(h).screen;
    await h.act({ action: 'row', row: 0, on: false });
    await h.act({ action: 'mode', mode: 'add' });
    assert.strictEqual(model(h).screen, screen);
    assert.notStrictEqual(model(h, true).screen, screen);
    const c = await columns(PLAIN);
    const before = model(c);
    await c.act({ action: 'column', field: 'isin', column: 0 });
    assert.strictEqual(model(c).screen, before.screen);
    await c.act({ action: 'headerRow', row: 1 });
    assert.notStrictEqual(model(c).screen, before.screen);
    assert.strictEqual(model(c).visit, before.visit, 'the focus stays where it is');
  });
});
