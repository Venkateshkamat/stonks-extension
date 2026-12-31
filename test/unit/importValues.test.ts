import * as assert from 'assert';
import { normalizeHeader, parseAmount, parseDay } from '../../src/import/values';

describe('parseAmount', () => {
  it('reads amounts with currencies, groups and signs', () => {
    const cases: Array<[string, number]> = [
      ['10', 10], ['0.25', 0.25], ['.5', 0.5], ['5.', 5], ['007', 7], ['0', 0],
      ['$1,234.50', 1234.5], ['1,234,567.89', 1234567.89], ['₹2,41,004.00', 241004], ['1,23,45,678', 12345678],
      ['Rs. 100', 100], ['Rs 100', 100], ['rs.1,000', 1000], ['INR 100', 100], ['USD 5', 5], ['US$5', 5], ['₹ 7.5', 7.5], ['1,234.50 USD', 1234.5], ['$5 USD', 5], ['₹5 INR', 5], ['0.123', 0.123], ['100,000', 100000], ['1.2e-7', 1.2e-7], ['1e+21', 1e21],
      ['(1,234.50)', -1234.5], ['($440.00)', -440], ['$(5.00)', -5],
      ['-$5', -5], ['$-250.00', -250], ['+$1.14', 1.14], ['-12.5', -12.5], ['- 5', -5], ['\u22125.25', -5.25], ['$\u2212250', -250],
      ['\u00a0$\u00a01,234.50\u00a0', 1234.5], [' 12 ', 12], ['1.2E-05', 0.000012], ['1e3', 1000], ['2.5E+2', 250],
    ];
    for (const [cell, expected] of cases) assert.strictEqual(parseAmount(cell), expected, JSON.stringify(cell));
  });

  it('never gives minus zero', () => {
    for (const zero of ['-0', '(0.00)', '-$0.00']) assert.ok(Object.is(parseAmount(zero), 0), zero);
  });

  it('refuses what is not clearly an amount', () => {
    const bad = [
      '', ' ', '-', '--', '---', 'N/A', 'n/a', 'NA', 'Incomplete', 'NaN', 'Infinity', 'abc', '$', '()', '%',
      '1.2.3', '12O', '$$5', '--5', '-$-5', '+-5', '-(5)', '(-5)', '5-', '1 234', '0x10', '1e', '1e400', '1e5000',
      '1.234,50', '1,5', '1,23', '12,34', '1,2345', '1,,234', ',123', '1,234,56', '0,123', '00,123', '012,345', '0,12,345', '-0,123', '(0,123)', '₹5 USD', '$5 INR', 'Rs. 5 USD', 'USD 5 INR', '$(₹5)', '€5', 'CA$5', '5 shares', '12.5%', '9'.repeat(100),
    ];
    for (const cell of bad) assert.strictEqual(parseAmount(cell), undefined, JSON.stringify(cell));
  });

  it('reads a percentage only when asked', () => {
    assert.strictEqual(parseAmount('12.5%', { percent: true }), 12.5);
    assert.strictEqual(parseAmount('+51.68 %', { percent: true }), 51.68);
    assert.strictEqual(parseAmount('(8.25%)', { percent: true }), -8.25);
    assert.strictEqual(parseAmount('3', { percent: true }), 3);
    for (const bad of ['5%%', '%5', '%']) assert.strictEqual(parseAmount(bad, { percent: true }), undefined, bad);
  });
});

describe('parseDay', () => {
  it('reads the ways brokers write a date', () => {
    const cases: Array<[string, string]> = [
      ['2024-03-01', '2024-03-01'], ['2024/3/1', '2024-03-01'],
      ['2024-03-01 10:22:11 UTC', '2024-03-01'], ['2024-03-01T23:59:59Z', '2024-03-01'], ['2024-03-01T10:22:11.123+05:30', '2024-03-01'], ['2024-03-01, 10:22:11', '2024-03-01'],
      ['3/1/2024', '2024-03-01'], ['03/01/2024', '2024-03-01'], ['3/1/24', '2024-03-01'], ['12/31/99', '1999-12-31'], ['1/1/70', '1970-01-01'], ['1/1/69', '2069-01-01'], ['1900-01-01', '1900-01-01'], ['1/15/2025 9:30 AM', '2025-01-15'],
      ['05-Mar-2024', '2024-03-05'], ['5 mar 24', '2024-03-05'], ['05 March 2024', '2024-03-05'],
      ['Mar 5, 2024', '2024-03-05'], ['Sept 5, 2024', '2024-09-05'], ['Jan-15-2025', '2025-01-15'], ['December 31,2024', '2024-12-31'],
      ['\u00a02024-02-29 ', '2024-02-29'],
    ];
    for (const [cell, expected] of cases) assert.strictEqual(parseDay(cell), expected, JSON.stringify(cell));
  });

  it('reads day-first numbers only when told to', () => {
    for (const cell of ['15-01-2025', '15/01/2025', '15.01.2025', '15/1/25']) {
      assert.strictEqual(parseDay(cell), undefined, cell);
      assert.strictEqual(parseDay(cell, { dayFirst: true }), '2025-01-15', cell);
    }
    assert.strictEqual(parseDay('02/03/2025'), '2025-02-03');
    assert.strictEqual(parseDay('02/03/2025', { dayFirst: true }), '2025-03-02');
    assert.strictEqual(parseDay('02-03-2025'), undefined, 'the order of a date with dashes is not known');
    assert.strictEqual(parseDay('1/15/2025', { dayFirst: true }), undefined);
    assert.strictEqual(parseDay('2025-01-15', { dayFirst: true }), '2025-01-15');
    assert.strictEqual(parseDay('Jan 15, 2025', { dayFirst: true }), '2025-01-15');
  });

  it('refuses unreal dates and other text', () => {
    const bad = ['', '--', 'N/A', '2025-02-29', '2025-13-01', '2/30/2025', '13/13/2025', '0/5/2025', '31-Apr-2025', '5-Foo-2025', '0024-03-01', '1899-12-31', '2024-03/01', '45000', '20250115', 'Various', '3/1/2024 and more', '2024-03-01 '.repeat(20)];
    for (const cell of bad) assert.strictEqual(parseDay(cell), undefined, JSON.stringify(cell));
  });
});

describe('normalizeHeader', () => {
  it('makes titles comparable', () => {
    const cases: Array<[string, string]> = [
      ['Qty.', 'qty'], ['  Average   Cost Basis ', 'average cost basis'], ['Avg. cost', 'avg. cost'], ['Today\u2019s Gain/Loss Dollar', "today's gain/loss dollar"],
      ['Average\nbuy\u00a0price', 'average buy price'], ['Reinvest?', 'reinvest'], ['Quantity *:', 'quantity'], ['Price ($)', 'price ($)'], ['\ufeffSymbol\u200b', 'symbol'], ['\u201cUnits\u201d', '"units"'], ['\u2018a\u2019 b\u02bcs', "'a' b's"], ['Q\u200bu\u200ca\u200dn\u2060tity', 'quantity'], ['', ''], ['...', ''],
    ];
    for (const [cell, expected] of cases) assert.strictEqual(normalizeHeader(cell), expected, JSON.stringify(cell));
  });

  it('gives the same result when applied twice', () => {
    for (const cell of ['Qty . .', ' A\u200b B?', 'Cost Basis:']) assert.strictEqual(normalizeHeader(normalizeHeader(cell)), normalizeHeader(cell));
  });
});
