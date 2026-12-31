import * as assert from 'assert';
import { parseWebviewMessage } from '../../src/panel/protocol';

const parse = (action: unknown) => parseWebviewMessage({ type: 'import', import: action });
const accepted = (action: object, expected: object = action) => assert.deepStrictEqual(parse(action), { type: 'import', import: expected }, JSON.stringify(action));
const refused = (actions: unknown[]) => {
  for (const action of actions) assert.strictEqual(parse(action), undefined, String(JSON.stringify(action)));
};
/** Not whole numbers from 0 up. */
const NOT_AN_INDEX = [-1, 0.5, NaN, Infinity, 2 ** 53, '1', null, undefined, true, [1], {}];

describe('parseWebviewMessage: the import screen', () => {
  it('cuts the step that the diagnostics report', () => {
    const msg = parseWebviewMessage({ type: 'diag', importStep: 'x'.repeat(5000) });
    assert.strictEqual(msg?.type === 'diag' && msg.importStep, 'x'.repeat(20));
  });

  it('passes on the button that opens it', () => {
    assert.deepStrictEqual(parseWebviewMessage({ type: 'startImport', import: { action: 'discard' } }), { type: 'startImport' });
  });

  it('passes on the plain buttons, without anything else that came with them', () => {
    for (const action of ['choose', 'cancel', 'keep', 'discard', 'continue', 'checkAgain']) {
      accepted({ action });
      accepted({ action, rev: 1, file: '/etc/passwd', __proto__x: 1 }, { action });
    }
  });

  it('refuses what is not an action', () => {
    refused([undefined, null, 'choose', 7, true, [], {}, { action: 'delete' }, { action: 'constructor' }, { action: 'toString' }, { action: ['choose'] }, { type: 'choose' }]);
    assert.strictEqual(parseWebviewMessage({ type: 'import' }), undefined);
    assert.strictEqual(parseWebviewMessage({ type: 'import', action: 'choose' }), undefined);
  });

  it('needs the number of the screen for an import, and whole numbers for rows', () => {
    accepted({ action: 'import', rev: 0 });
    refused(NOT_AN_INDEX.map((rev) => ({ action: 'import', rev })));
    accepted({ action: 'row', row: 499, on: false });
    refused(NOT_AN_INDEX.map((row) => ({ action: 'row', row, on: true })));
    refused([undefined, 0, 1, 'true', null].map((on) => ({ action: 'row', row: 0, on })));
    refused([undefined, 0, 'false'].map((on) => ({ action: 'allRows', on })));
    accepted({ action: 'allRows', on: true });
  });

  it('knows three things to do with the old holdings', () => {
    for (const mode of ['replace-broker', 'replace-all', 'add']) accepted({ action: 'mode', mode });
    refused([undefined, '', 'delete', 'ADD', 'replace', ['add']].map((mode) => ({ action: 'mode', mode })));
  });

  it('takes a column of a known field, or none', () => {
    for (const field of ['symbol', 'isin', 'quantity', 'price', 'totalCost', 'date', 'account']) accepted({ action: 'column', field, column: 3 });
    accepted({ action: 'column', field: 'date' });
    accepted({ action: 'column', field: 'date', column: null }, { action: 'column', field: 'date' });
    refused(['broker', 'market', 'sheet', '__proto__', 'constructor', '', undefined].map((field) => ({ action: 'column', field, column: 1 })));
    refused([-1, 1.5, '1', NaN, true].map((column) => ({ action: 'column', field: 'price', column })));
  });

  it('takes a worksheet, a title row (or none) and a market', () => {
    accepted({ action: 'sheet', sheet: 0 });
    refused(NOT_AN_INDEX.map((sheet) => ({ action: 'sheet', sheet })));
    accepted({ action: 'headerRow', row: -1 });
    accepted({ action: 'headerRow', row: 12 });
    refused([-2, -1.5, 0.5, '0', NaN, undefined, null].map((row) => ({ action: 'headerRow', row })));
    for (const market of ['NSE', 'BSE', 'US', 'CRYPTO']) accepted({ action: 'market', market });
    refused(['nse', 'LSE', '', undefined, 1].map((market) => ({ action: 'market', market })));
  });

  it('cuts the broker name to 40 characters and takes only text', () => {
    accepted({ action: 'broker', text: '' });
    accepted({ action: 'broker', text: 'x'.repeat(100_000) }, { action: 'broker', text: 'x'.repeat(40) });
    refused([undefined, null, 5, ['a'], { toString: 'a' }].map((text) => ({ action: 'broker', text })));
  });
});
