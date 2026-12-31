import * as assert from 'assert';
import { guessColumns } from '../../src/import/columns';
import { applyColumns } from '../../src/import/interpret';
import { ImportFileError, MAX_IMPORT_BYTES, readImportFile } from '../../src/import/readFile';
import { buildXlsx, buildZip } from '../xlsxBuilder';

const text = (s: string, encoding: BufferEncoding = 'utf8'): Uint8Array => new Uint8Array(Buffer.from(s, encoding));
const rowsOf = (bytes: Uint8Array): string[][] => readImportFile('sample.csv', bytes)[0].rows;

function refuses(bytes: Uint8Array, message: RegExp, name = 'sample.csv'): void {
  assert.throws(() => readImportFile(name, bytes), (e: unknown) => {
    assert.ok(e instanceof ImportFileError, String(e));
    assert.match(e.message, message);
    return true;
  });
}

describe('readImportFile', () => {
  const rows = [['Symbol', 'Price'], ['AAA', '₹5']];
  const csv = 'Symbol,Price\nAAA,₹5\n';

  it('gives a text file as one sheet with the name of the file', () => {
    assert.deepStrictEqual(readImportFile('sample.csv', text(csv)), [{ name: 'sample.csv', rows }]);
  });

  it('goes by content, not by name', () => {
    const book = buildXlsx([{ name: 'Equity', rows: [['Symbol'], ['AAA']] }]);
    assert.deepStrictEqual(readImportFile('sample.csv', book), [{ name: 'Equity', rows: [['Symbol'], ['AAA']] }]);
    assert.deepStrictEqual(readImportFile('sample.xls', text(csv))[0].rows, rows);
    assert.deepStrictEqual(rowsOf(text('Name,Price\n<b>AAA</b>,1'))[1], ['<b>AAA</b>', '1'], 'a tag further on is just text');
    assert.deepStrictEqual(rowsOf(text('PK,Price\nAAA,1')), [['PK', 'Price'], ['AAA', '1']]);
  });

  it('reads UTF-8 and UTF-16 with a byte order mark', () => {
    assert.deepStrictEqual(rowsOf(text(`\ufeff${csv}`)), rows);
    const utf16 = Buffer.from(`\ufeff${csv}`, 'utf16le');
    assert.deepStrictEqual(rowsOf(new Uint8Array(utf16)), rows);
    assert.deepStrictEqual(rowsOf(new Uint8Array(Buffer.from(utf16).swap16())), rows);
    assert.deepStrictEqual(rowsOf(new Uint8Array(Buffer.concat([Buffer.from(utf16).swap16(), Buffer.from([0])]))), rows, 'one byte too many');
  });

  it('falls back to windows-1252', () => {
    const bytes = new Uint8Array([...text('Name,Price\nSoci'), 0xe9, 0x74, 0xe9, 0x2c, 0x80, 0x35, 0x0a, ...text('Today'), 0x92, ...text('s,1')]);
    assert.deepStrictEqual(rowsOf(bytes), [['Name', 'Price'], ['Société', '€5'], ['Today’s', '1']]);
  });

  it('reads a view into a larger buffer', () => {
    const book = buildXlsx([{ name: 'S', rows: [['x']] }]);
    const padded = new Uint8Array(book.length + 20).fill(7);
    padded.set(book, 10);
    assert.deepStrictEqual(rowsOf(padded.subarray(10, 10 + book.length)), [['x']]);
    const utf16 = new Uint8Array([9, ...Buffer.from('\ufeffa,b', 'utf16le').swap16(), 9]);
    const before = utf16.slice();
    assert.deepStrictEqual(rowsOf(utf16.subarray(1, utf16.length - 1)), [['a', 'b']]);
    assert.deepStrictEqual(utf16, before, 'the bytes of the caller are left alone');
  });

  it('refuses other kinds of file and says what to do', () => {
    refuses(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), /password.*\.xlsx or CSV/s, 'sample.xlsx');
    refuses(text('%PDF-1.7\n1 0 obj'), /PDF/);
    refuses(text('\n <table><tr><td>Symbol</td></tr></table>'), /web page/, 'sample.xls');
    refuses(text('<!DOCTYPE html><html></html>'), /web page/);
    refuses(text('\ufeff<?xml version="1.0"?><Workbook/>'), /XML/, 'sample.xls');
    refuses(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]), /not a CSV or Excel/);
    refuses(text('Symbol,Price', 'utf16le'), /not a CSV or Excel/);
    refuses(buildZip([['[Content_Types].xml', '<Types/>'], ['word/document.xml', '<document/>']]), /not an Excel workbook/, 'sample.xlsx');
    for (const part of ['[Content_Types].xml', 'mimetype', 'Index/Document.iwa']) refuses(buildZip([[part, 'x']]), /not an Excel workbook/);
    refuses(buildZip([['holdings.csv', 'Symbol,Qty']]), /zip file.*Unzip it first/, 'sample.zip');
    refuses(buildZip([]), /zip file/, 'sample.zip');
  });

  it('refuses a file with nothing in it', () => {
    for (const nothing of ['', ' \n\n', '\ufeff', ',,\n,,']) refuses(text(nothing), /empty/);
    refuses(buildXlsx([{ name: 'S', rows: [] }]), /empty/);
    refuses(buildXlsx([{ name: 'S', rows: [['x']], hidden: true }]), /empty/);
  });

  it('refuses a file over the size limit, not one at the limit', () => {
    refuses(new Uint8Array(MAX_IMPORT_BYTES + 1).fill(0x61), /larger than 10 MB/);
    assert.strictEqual(rowsOf(new Uint8Array(MAX_IMPORT_BYTES).fill(0x61)).length, 1);
  });

  it('cuts every cell to 2,000 characters', () => {
    const long = 'x'.repeat(5_000);
    const cut = [['Symbol', 'x'.repeat(2_000)]];
    assert.deepStrictEqual(rowsOf(text(`Symbol,${long}`)), cut);
    assert.deepStrictEqual(rowsOf(text(`Symbol,"${long}"`)), cut);
    for (const inlineStrings of [false, true]) assert.deepStrictEqual(rowsOf(buildXlsx([{ name: 'S', rows: [['Symbol', long]] }], { inlineStrings })), cut);
  });

  it('is not held up by many cells that point to one huge text', () => {
    const huge = 'Invented words 12345 '.repeat(50_000);
    const rows = [['Ticker', 'Units', 'Average price', 'Name'], ...Array.from({ length: 2_000 }, () => ['AAPL', '1', '10', huge])];
    const sheets = readImportFile('a.xlsx', buildXlsx([{ name: 'x', rows }]));
    const start = Date.now();
    // Each row is a holding here, so the file is refused, but only after all of it has been read.
    assert.throws(() => applyColumns(sheets, guessColumns(sheets)), /2,000 rows/);
    // It took ten times this with the whole texts, and takes a hundredth with them cut.
    assert.ok(Date.now() - start < 3_000, `${Date.now() - start} ms`);
  }).timeout(60_000);

  it('never quotes the contents of the file in a message', () => {
    refuses(text('\0SECRET-VALUE,1'), /^(?!.*SECRET)/);
    refuses(buildXlsx([{ name: 'SECRET', rows: [['SECRET']] }], { parts: { 'xl/worksheets/sheet1.xml': '<worksheet><SECRET' } }), /^(?!.*SECRET)/);
  });
});
