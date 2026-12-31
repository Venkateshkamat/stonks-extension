import * as assert from 'assert';
import { accountLabel, accountLabels, safeText, sameAccount } from '../../src/import/accounts';
import { guessColumns } from '../../src/import/columns';
import { applyColumns, interpretSheets } from '../../src/import/interpret';
import { readImportFile } from '../../src/import/readFile';

describe('account labels', () => {
  it('starts with the last four digits of the number, then the name', () => {
    assert.strictEqual(accountLabel('ROTH IRA', 'X00098761'), '…8761 ROTH IRA');
    assert.strictEqual(accountLabel('', 'X00098761'), '…8761');
    assert.strictEqual(accountLabel(undefined, '7XX-98761'), '…8761');
    assert.strictEqual(accountLabel(' ', '12'), '…12');
    assert.strictEqual(accountLabel('Individual', 'no digits'), 'Individual');
    assert.strictEqual(accountLabel('', 'no digits'), undefined);
    assert.strictEqual(accountLabel(), undefined);
  });

  it('cuts account numbers out of names, also grouped ones', () => {
    assert.strictEqual(accountLabel('Joint 200098761 main'), 'Joint …8761 main');
    assert.strictEqual(accountLabel('X00098761'), '…8761');
    assert.strictEqual(accountLabel('Brokerage 1234-5678'), 'Brokerage …5678');
    assert.strictEqual(accountLabel('1234 5678 9012'), '…9012');
    assert.strictEqual(accountLabel('٠١٢٣٤٥٦٧'), '…٤٥٦٧', 'digits of other scripts');
    assert.strictEqual(accountLabel('401(k) 2024'), '401(k) 2024');
  });

  it('keeps labels short and on one line', () => {
    assert.strictEqual(accountLabel('Roth\n IRA'), 'Roth IRA');
    const long = accountLabel('a'.repeat(200))!;
    assert.strictEqual(Array.from(long).length, 60);
    assert.ok(long.endsWith('…'));
  });

  it('labels an account the same whatever else is in the file', () => {
    const accounts = [{ name: 'Individual', number: 'X00098761' }, { name: 'Individual', number: 'X00098762' }, { name: 'Roth IRA' }, { number: 'X00098764' }, {}];
    const labels = ['…8761 Individual', '…8762 Individual', 'Roth IRA', '…8764', undefined];
    assert.deepStrictEqual(accountLabels(accounts), labels);
    accounts.forEach((account, i) => assert.deepStrictEqual(accountLabels([account]), [labels[i]]));
  });

  it('numbers accounts that still look the same, in file order and within the length', () => {
    const two = [{ name: 'Individual', number: 'X1118761' }, { name: 'Individual', number: 'Y2228761' }, { number: '18761' }, { number: '28761' }, { name: 'individual', number: '38761' }, {}, {}];
    assert.deepStrictEqual(accountLabels(two), ['…8761 Individual', '…8761 Individual (2)', '…8761', '…8761 (2)', '…8761 individual (3)', undefined, undefined]);
    const long = accountLabels([{ name: 'a'.repeat(99) }, { name: 'a'.repeat(99) }, { name: 'a'.repeat(99) }]) as string[];
    assert.deepStrictEqual([new Set(long).size, long.map((l) => Array.from(l).length <= 60), long[2].endsWith('… (3)')], [3, [true, true, true], true]);
  });

  it('makes other text safe to show without spoiling options and percentages', () => {
    assert.strictEqual(safeText('Transfer to 200098761'), 'Transfer to …8761');
    assert.strictEqual(safeText('T-BILL 0.00000% 06/11/2026'), 'T-BILL 0.00000% 06/11/2026');
    assert.strictEqual(safeText('NVDA260618C200'), 'NVDA260618C200');
    assert.strictEqual(Array.from(safeText('x'.repeat(500))).length, 80);
  });

  it('knows an account again when one file left the numbers out', () => {
    for (const [a, b] of [['Individual', 'Individual'], [undefined, undefined], ['…8761', '…8761'], ['…8761 Individual', 'Individual'], ['…8761 Individual (2)', 'Individual (2)']] as const) {
      assert.ok(sameAccount(a, b) && sameAccount(b, a), `${a} / ${b}`);
    }
    for (const [a, b] of [['Individual', 'ROTH IRA'], ['…8761 Individual', '…8762 Individual'], ['…8761', '…8762'], ['…8761', '…8761 (2)'], ['…8761 Individual (2)', 'Individual'], ['Individual', undefined], ['…8761 Individual', undefined], ['…8761', undefined], ['…8761', 'Individual']] as const) {
      assert.ok(!sameAccount(a, b) && !sameAccount(b, a), `${a} / ${b}`);
    }
  });
});

describe('masking what identifies a person', () => {
  it('cuts client IDs, PANs and numbers grouped in any way down to four digits', () => {
    for (const [name, label] of [
      ['AB1234', '…1234'],
      ['ABCDE1234F', '…1234'],
      ['5WT12AB34', '…1234'],
      ['U1234567', '…4567'],
      ['1234 - 5678', '…5678'],
      ['1234--5678', '…5678'],
      ['1234#5678', '…5678'],
      ['1234 : 5678', '…5678'],
      ['1.234.567', '…4567'],
      ['X1234 5678', '…5678'],
      ['1 2 3 4 5 6 7 8', '…5678'],
      ['Roth AB1234 IRA', 'Roth …1234 IRA'],
      ['Margin 12 34 56 78', 'Margin …5678'],
    ]) assert.strictEqual(accountLabel(name), label, name);
  });

  it('makes no exceptions in the names that are stored with the holdings', () => {
    for (const [name, label] of [['Acct $12345678', 'Acct $…5678'], ['A/c Rs.123456', 'A/c Rs.…3456'], ['1234.5678', '…5678'], ['US1234567890', '…7890'], ['IRA 250620C240123', 'IRA …0123']]) assert.strictEqual(accountLabel(name), label, name);
    assert.strictEqual(accountLabel('150.25'), '150.25', 'a price is no account number');
    const rows = readImportFile('x.csv', Buffer.from('Symbol,Qty,Avg cost\nA,1,2'));
    assert.strictEqual(applyColumns(rows, { ...guessColumns(rows), broker: 'My $12345678' }).broker, 'My $…5678');
  });

  it('drops e-mail addresses, and keeps names', () => {
    assert.strictEqual(accountLabel('john.doe@example.com'), undefined);
    assert.strictEqual(accountLabel('Jane Roe jane@example.co.in IRA'), 'Jane Roe IRA');
    assert.strictEqual(safeText('TRANSFER jd@example.com DONE'), 'TRANSFER DONE');
    assert.strictEqual(safeText('ABCDE1234F jd@example.com 1234 5678'), '…5678');
    assert.strictEqual(safeText('TRANSFER TO 1234-5678 JOHN DOE'), 'TRANSFER TO …5678 JOHN DOE');
  });

  it('leaves options, bonds, funds and ISINs readable', () => {
    for (const text of [
      'AAPL250620C240',
      ' -NVDA260618C200',
      'ADBE 260618C00400000',
      'NVDA JUN 18 2026 $200 CALL',
      "NVDA Jan 16 '26 $150 Call",
      'ADBE 18JUN26 400 C',
      'AAPL 01/17/2025 230.00 C',
      'CALL COSTCO WHSL CORP $950 EXP 06/18/26',
      'US TREASURY NOTE 4.125% 11/30/2028',
      'UNITED STATES TREAS BILLS ZERO CPN 0.00000% 06/11/2026',
      'T 4 1/8 11/15/32',
      '736GS2052-GS',
      '364D120325-TB',
      'NIFTY24DEC24500CE',
      'INE009A01021',
      'US0378331005',
      'VANGUARD TARGET RETIREMENT 2050 FUND',
    ]) assert.strictEqual(safeText(text), text.trim(), text);
  });

  it('masks the name typed for the broker and every account column', () => {
    const rows = readImportFile('x.csv', Buffer.from('Account,Symbol,Qty,Avg cost\nAB1234,AAPL,1,1'));
    for (const [typed, stored] of [['Zerodha 1234-5678', 'Zerodha …5678'], ['AB1234', '…1234'], ['X1234 5678', '…5678'], ['me@example.com', 'Other']]) {
      const file = applyColumns(rows, { ...guessColumns(rows), broker: typed });
      assert.deepStrictEqual([file.broker, file.holdings[0].account], [stored, '…1234'], typed);
    }
  });

  it('E*TRADE: shows the last digits of a grouped number, not the first', () => {
    for (const [account, label] of [['1234-5678', '…5678'], ['IRA 1234-5678', 'IRA …5678'], ['Individual Brokerage -8761', '…8761 Individual Brokerage']]) {
      const r = interpretSheets(readImportFile('p.csv', Buffer.from(['Account,Net Account Value,X', `"${account}",1,2`, 'Symbol,Last Price $,Quantity,Price Paid $,Value $', 'IBM,1,1,1,1'].join('\n'))), 'p.csv');
      assert.strictEqual(r.kind, 'parsed');
      assert.strictEqual((r as { file: { holdings: Array<{ account?: string }> } }).file.holdings[0].account, label, account);
    }
  });
});

describe('the limit of what is masked', () => {
  it('leaves a date with the day first readable', () => {
    for (const text of ['Balance as of 31/12/2026', 'Balance as of 31-12-2026', 'Balance as of 31.12.2026', 'Valued on 1/2/2026.', 'From 05.04.2024, to 31.03.2025']) assert.strictEqual(safeText(text), text);
  });

  it('still cuts grouped numbers that only look a little like a date', () => {
    for (const [text, masked] of [
      ['1234-5678-2026', '…2026'],
      ['12.345.678', '…5678'],
      ['32/12/2026', '…2026'],
      ['31/13/2026', '…2026'],
      ['31/12-2026', '…2026'],
      ['31-12-20261', '…0261'],
      ['131-12-2026', '…2026'],
      ['45-31-12-2026', '…2026'],
      ['31.12.2026.45', '…2645'],
    ]) assert.strictEqual(safeText(text), masked, text);
  });

  it('does not take any long number with a C or P in it for an option', () => {
    assert.strictEqual(safeText('IRA 123456P78901234567'), 'IRA …4567');
  });

  it('keeps up to four digits, and masks from five, or from four when letters are mixed in', () => {
    for (const text of ['1234', 'IRA 12 34', 'ABC123', '401(k) 2024', 'S&P500']) assert.strictEqual(safeText(text), text);
    for (const [text, masked] of [['12345', '…2345'], ['IRA 123 45', 'IRA …2345'], ['A1234', '…1234'], ['AB12CD34', '…1234']]) assert.strictEqual(safeText(text), masked, text);
  });
});
