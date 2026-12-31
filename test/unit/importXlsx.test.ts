import * as assert from 'assert';
import { ImportFileError } from '../../src/import/fileError';
import { parseAmount } from '../../src/import/values';
import { readXlsx } from '../../src/import/xlsx';
import { buildXlsx, buildZip, relations, sharedStringsXml, worksheetXml, XlsxOptions } from '../xlsxBuilder';

/** The rows of a workbook whose only sheet has these hand-written <row> elements. */
function rowsFrom(rowsXml: string, options: XlsxOptions = {}): string[][] {
  return readXlsx(buildXlsx([{ name: 'S', rows: [] }], { ...options, parts: { 'xl/worksheets/sheet1.xml': worksheetXml(rowsXml), ...options.parts } }))[0].rows;
}

const number = (v: string): string => rowsFrom(`<row><c><v>${v}</v></c></row>`)[0][0];

function refuses(bytes: Uint8Array, message: RegExp = /damaged/): void {
  assert.throws(() => readXlsx(bytes), (e: unknown) => {
    assert.ok(e instanceof ImportFileError, String(e));
    assert.match(e.message, message);
    return true;
  });
}

describe('readXlsx', () => {
  const rows = [['Symbol', 'Qty', 'Price'], ['AAA', 10, 5.5], ['B&B <"x">', null, 7]];
  const read = [['Symbol', 'Qty', 'Price'], ['AAA', '10', '5.5'], ['B&B <"x">', '', '7']];

  it('reads text and numbers, however the zip was written', () => {
    const variants: XlsxOptions[] = [{}, { inlineStrings: true }, { zip: { store: true } }, { zip: { dataDescriptor: true } }, { zip: { store: true, dataDescriptor: true } }, { zip: { comment: 'made by a test' } }];
    for (const zip64 of ['sizes', 'entries', 'end'] as const) variants.push({ zip: { zip64 } }, { zip: { zip64, dataDescriptor: true, comment: 'zip64' } });
    for (const options of variants) assert.deepStrictEqual(readXlsx(buildXlsx([{ name: 'Equity', rows }], options)), [{ name: 'Equity', rows: read }], JSON.stringify(options));
  });

  it('gives visible sheets in the order of the workbook and skips hidden ones', () => {
    const book = buildXlsx([{ name: 'Mutual & Funds', rows: [['b']] }, { name: 'Notes', rows: [['secret']], hidden: true }, { name: 'Equity', rows: [] }, { name: 'Last', rows: [['a']] }]);
    assert.deepStrictEqual(readXlsx(book), [{ name: 'Mutual & Funds', rows: [['b']] }, { name: 'Equity', rows: [] }, { name: 'Last', rows: [['a']] }]);
  });

  it('skips sheets that Excel does not even list', () => {
    const workbook = '<workbook xmlns:r="r"><sheets><sheet name="A" state="veryHidden" r:id="rId1"/><sheet name="B" state="visible" r:id="rId2"/></sheets></workbook>';
    assert.deepStrictEqual(readXlsx(buildXlsx([{ name: 'A', rows: [['a']] }, { name: 'B', rows: [['b']] }], { parts: { 'xl/workbook.xml': workbook } })), [{ name: 'B', rows: [['b']] }]);
  });

  it('follows the relations to sheets and strings, with absolute, relative and differently cased paths', () => {
    const book = buildXlsx([{ name: 'A', rows: [] }, { name: 'B', rows: [] }, { name: 'C', rows: [] }], {
      parts: {
        'xl/_rels/workbook.xml.rels': relations([['rId1', 'worksheet', '/xl/data/one.xml'], ['rId2', 'worksheet', '../other/./Two.xml'], ['rId3', 'chartsheet', 'chart.xml'], ['x', 'sharedStrings', '/xl/text.xml']]),
        'xl/sharedStrings.xml': null,
        'xl/text.xml': sharedStringsXml(['<t>zero</t>', '<t>one</t>']),
        'xl/data/one.xml': worksheetXml('<row><c t="s"><v>0</v></c></row>'),
        'other/two.xml': worksheetXml('<row><c t="s"><v>1</v></c></row>'),
      },
    });
    assert.deepStrictEqual(readXlsx(book), [{ name: 'A', rows: [['zero']] }, { name: 'B', rows: [['one']] }]);
  });

  it('finds a workbook part with another name', () => {
    const workbook = '<workbook xmlns:r="r"><sheets><sheet name="S" r:id="a"/></sheets></workbook>';
    const book = buildZip([['_rels/.rels', relations([['rId1', 'officeDocument', '/main/book2.xml']])], ['main/book2.xml', workbook], ['main/_rels/book2.xml.rels', relations([['a', 'worksheet', 's.xml']])], ['main/s.xml', worksheetXml('<row><c><v>1</v></c></row>')]]);
    assert.deepStrictEqual(readXlsx(book), [{ name: 'S', rows: [['1']] }]);
  });

  it('puts cells in their column and fills the gaps', () => {
    assert.deepStrictEqual(rowsFrom('<row r="3"><c r="B3"><v>1</v></c><c r="D3"><v>2</v></c><c><v>3</v></c></row>'), [['', '1', '', '2', '3']]);
    const wide = rowsFrom('<row><c r="BC12"><v>9</v></c></row>')[0];
    assert.strictEqual(wide.length, 55);
    assert.strictEqual(wide[54], '9');
    assert.ok(wide.slice(0, 54).every((c) => c === ''));
  });

  it('leaves out rows with nothing in them and empty cells at the end of a row', () => {
    assert.deepStrictEqual(rowsFrom('<row r="1"/><row r="2"><c r="A2" s="1"/></row><row r="3"><c r="A3"><v>1</v></c><c r="B3" s="1"/></row><row r="900000"><c r="A900000" t="str"><v> </v></c></row>'), [['1']]);
  });

  it('joins rich text and ignores reading aids', () => {
    const strings = sharedStringsXml(['<r><rPr><b/></rPr><t>Avg. </t></r><r><t xml:space="preserve">cost </t></r>', '<t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh><phoneticPr fontId="1"/>', '<t/>']);
    const cells = '<row><c t="s"><v>0</v></c><c t="s"><v>1</v></c><c t="s"><v>2</v></c><c t="s"/><c t="inlineStr"><is><r><t>in</t></r><r><t>line</t></r></is></c></row>';
    assert.deepStrictEqual(rowsFrom(cells, { parts: { 'xl/sharedStrings.xml': strings } }), [['Avg. cost', '東京', '', '', 'inline']]);
  });

  it('is not confused by namespaces on a cell or comments in a value', () => {
    assert.deepStrictEqual(rowsFrom('<row><c r="B1" xmlns:r="u"><v>1<!-- x -->2</v></c></row>'), [['', '12']]);
  });

  it('finds parts whose names have backslashes or start with a slash', () => {
    const slashed = buildZip([['/xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="S" r:id="a"/></sheets></workbook>'], ['/xl/_rels/workbook.xml.rels', relations([['a', 'worksheet', 's.xml']])], ['\\xl\\s.xml', worksheetXml('<row><c><v>1</v></c></row>')]]);
    assert.deepStrictEqual(readXlsx(slashed)[0].rows, [['1']]);
    const book = buildZip([['xl\\workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="S" r:id="a"/></sheets></workbook>'], ['xl\\_rels\\workbook.xml.rels', relations([['a', 'worksheet', 's.xml']])], ['xl\\s.xml', worksheetXml('<row><c><v>1</v></c></row>')]]);
    assert.deepStrictEqual(readXlsx(book)[0].rows, [['1']]);
  });

  it('gives formula results, booleans and no errors', () => {
    const cells = '<row><c t="str"><f>A1&amp;"x"</f><v>AAx</v></c><c><f>1+1</f><v>2</v></c><c t="b"><v>1</v></c><c t="b"><v>0</v></c><c t="e"><v>#N/A</v></c><c><f>B1</f></c><c><v>5</v></c></row>';
    assert.deepStrictEqual(rowsFrom(cells), [['AAx', '2', 'TRUE', 'FALSE', '', '', '5']]);
  });

  it('writes numbers as plain digits without binary noise', () => {
    const cases: Array<[string, string]> = [
      ['2410.0400000000004', '2410.04'], ['0.30000000000000004', '0.3'], ['1.2E-05', '0.000012'], ['1.5E+3', '1500'], ['-1.25E-3', '-0.00125'], ['-12.50', '-12.5'],
      ['0', '0'], ['0.0', '0'], ['100', '100'], ['1234567890123456', '1234567890123456'], ['0.12345678', '0.12345678'], ['123456789012.35', '123456789012.35'], ['1234567890123.45', '1234567890123.45'], ['123456789012.34999', '123456789012.35'], ['-0.0', '0'], ['99999.999999999985', '100000'], [' 5 ', '5'],
    ];
    for (const [stored, expected] of cases) assert.strictEqual(number(stored), expected, stored);
  });

  it('gives very small and very large numbers in a form parseAmount reads', () => {
    for (const [stored, amount] of [['1.2E-7', 1.2e-7], ['1.0000000000000001E-8', 1e-8], ['1E+21', 1e21], ['1E308', 1e308]] as const) assert.strictEqual(parseAmount(number(stored)), amount, stored);
    assert.ok(number('1E308').length < 10, 'not 309 digits');
  });

  describe('dates', () => {
    const dated = (serial: number, format: string, options: XlsxOptions = {}): string => readXlsx(buildXlsx([{ name: 'S', rows: [[serial]] }], { ...options, columnFormats: { 0: format } }))[0].rows[0][0];

    it('are read with custom formats, without the time', () => {
      for (const format of ['yyyy-mm-dd', 'dd-mmm-yyyy', 'm/d/yy h:mm', '[$-409]d-mmm-yy;@', '[Red]DD/MM/YYYY', 'mmm-yy']) assert.strictEqual(dated(45352, format), '2024-03-01', format);
      assert.strictEqual(dated(45352.75, 'yyyy-mm-dd hh:mm'), '2024-03-01');
      assert.strictEqual(dated(45351.99999999999, 'yyyy-mm-dd'), '2024-03-01');
    });

    it('are not seen in other formats', () => {
      for (const format of ['0.00', '#,##0.00 "days"', '[Yellow]0.0', '\\d0', '0_d', 'General', 'h:mm', '[h]:mm:ss', '0;d', '"₹"#,##0;"dy"0']) assert.strictEqual(dated(45352.5, format), '45352.5', format);
    });

    it('are read with built-in formats, looking only at cell styles', () => {
      const styles = '<styleSheet><cellStyleXfs><xf numFmtId="0"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="15"/><xf numFmtId="16"/><xf numFmtId="17"/><xf numFmtId="22"/><xf numFmtId="4"/><xf numFmtId="20"/></cellXfs></styleSheet>';
      const cells = `<row>${[0, 1, 2, 3, 4, 5, 6, 7, 99].map((s) => `<c s="${s}"><v>45352</v></c>`).join('')}</row>`;
      assert.deepStrictEqual(rowsFrom(cells, { parts: { 'xl/styles.xml': styles } }), [['45352', ...Array<string>(5).fill('2024-03-01'), '45352', '45352', '45352']]);
    });

    it('are not assumed for a style that names no format', () => {
      const styles = '<styleSheet><cellXfs><xf/><xf fontId="1"/></cellXfs></styleSheet>';
      assert.deepStrictEqual(rowsFrom('<row><c><v>45352</v></c><c s="1"><v>45352</v></c></row>', { parts: { 'xl/styles.xml': styles } }), [['45352', '45352']]);
    });

    it('honour the 1904 calendar and the leap day of 1900 that never was', () => {
      assert.strictEqual(dated(43890, 'yyyy-mm-dd', { date1904: true }), '2024-03-01');
      const workbook = (value: string): string => `<workbook xmlns:r="r"><workbookPr date1904="${value}"/><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>`;
      for (const [value, day] of [['true', '2024-03-01'], ['1', '2024-03-01'], ['0', '2020-02-29'], ['false', '2020-02-29']]) assert.strictEqual(dated(43890, 'yyyy-mm-dd', { parts: { 'xl/workbook.xml': workbook(value) } }), day, value);
      assert.strictEqual(dated(0, 'yyyy-mm-dd', { date1904: true }), '1904-01-01');
      assert.strictEqual(dated(1, 'yyyy-mm-dd'), '1900-01-01');
      assert.strictEqual(dated(59, 'yyyy-mm-dd'), '1900-02-28');
      assert.strictEqual(dated(61, 'yyyy-mm-dd'), '1900-03-01');
    });

    it('stay numbers when no such day exists, and may be stored as text', () => {
      for (const n of [0, -5, 99999999]) assert.strictEqual(dated(n, 'yyyy-mm-dd'), String(n));
      assert.deepStrictEqual(rowsFrom('<row><c t="d"><v>2024-03-01T00:00:00</v></c><c t="d"><v>2024-03-01</v></c></row>'), [['2024-03-01', '2024-03-01']]);
    });
  });

  it('reads prefixed tags, entities, comments and CDATA', () => {
    const sheet = `<?xml version="1.0"?><!-- <x:row> --><x:worksheet xmlns:x="m"><x:sheetData><x:row a='>'><x:c r='A1' t="str"><x:v>&#8377;&#x20B9;&amp;lt;&unknown;&#0;</x:v></x:c><x:c t="str"><x:v><![CDATA[<b> & &amp;]]></x:v></x:c><x:c t="inlineStr"><x:is><x:t>_x000D_a_x005F_x_</x:t></x:is></x:c></x:row></x:sheetData><x:c><x:v>8</x:v></x:c></x:worksheet>`;
    assert.deepStrictEqual(rowsFrom('', { parts: { 'xl/worksheets/sheet1.xml': sheet } }), [['₹₹&lt;&unknown;', '<b> & &amp;', 'a_x_']]);
  });

  describe('broken and hostile files', () => {
    const good = buildXlsx([{ name: 'S', rows: [['Symbol', 'Qty'], ['AAA', 1]] }]);

    it('refuses a file cut off anywhere', () => {
      const wide = buildXlsx([{ name: 'S', rows: [['AAA', 1]] }], { zip: { zip64: 'end' } });
      for (const whole of [good, wide]) for (let length = 0; length < whole.length; length += 13) refuses(whole.subarray(0, length));
    });

    it('either reads a file with changed bytes or refuses it properly', () => {
      for (const zip64 of [undefined, 'end'] as const) {
        const whole = buildXlsx([{ name: 'S', rows: [['AAA', 1]] }], { zip: { zip64 } });
        for (let i = 0; i < whole.length; i++) {
          for (const value of [0x00, 0xff, whole[i] ^ 0x10]) {
            const bytes = whole.slice();
            bytes[i] = value;
            try {
              readXlsx(bytes);
            } catch (e) {
              assert.ok(e instanceof ImportFileError, `byte ${i}: ${String(e)}`);
            }
          }
        }
      }
    });

    it('refuses XML that stops halfway instead of giving fewer rows', () => {
      const whole = worksheetXml('<row><c r="A1"><v>1</v></c></row>');
      for (const cut of [whole.indexOf('</worksheet>'), whole.indexOf('</row>'), whole.indexOf('r="A1"') + 3, whole.indexOf('</v>') + 1]) refuses(buildXlsx([{ name: 'S', rows: [] }], { parts: { 'xl/worksheets/sheet1.xml': whole.slice(0, cut) } }));
    });

    it('refuses a workbook with a missing sheet', () => {
      refuses(buildXlsx([{ name: 'S', rows: [['x']] }], { parts: { 'xl/worksheets/sheet1.xml': null } }));
      refuses(buildXlsx([{ name: 'S', rows: [['x']] }], { parts: { 'xl/_rels/workbook.xml.rels': null } }));
    });

    it('refuses a cell whose text is missing instead of leaving it blank', () => {
      for (const index of ['1', '99', '-1', '0.5', 'x']) refuses(buildXlsx([{ name: 'S', rows: [['only']] }], { parts: { 'xl/worksheets/sheet1.xml': worksheetXml(`<row><c t="s"><v>${index}</v></c></row>`) } }));
      refuses(buildXlsx([{ name: 'S', rows: [['AAA']] }], { parts: { 'xl/sharedStrings.xml': null } }));
      assert.deepStrictEqual(readXlsx(buildXlsx([{ name: 'S', rows: [[1]] }], { parts: { 'xl/sharedStrings.xml': null } }))[0].rows, [['1']], 'fine when no cell needs it');
    });

    it('notices every changed bit in the data of a sheet', () => {
      const book = buildXlsx([{ name: 'S', rows: [['AAA', 1234.5]] }], { zip: { store: true } });
      const sheet = Buffer.from(book).indexOf('<worksheet');
      for (let i = sheet; i < Buffer.from(book).indexOf('</worksheet>') + 12; i++) {
        for (let bit = 0; bit < 8; bit++) {
          const bytes = book.slice();
          bytes[i] ^= 1 << bit;
          refuses(bytes);
        }
      }
    });

    it('refuses a part whose header is not where the zip says', () => {
      const bytes = Buffer.from(good);
      bytes[bytes.indexOf('xl/worksheets/sheet1.xml') - 30] ^= 1;
      refuses(bytes);
    });

    it('takes the first of two parts with the same name', () => {
      const twice = buildZip([
        ['xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="S" r:id="a"/></sheets></workbook>'],
        ['xl/_rels/workbook.xml.rels', relations([['a', 'worksheet', 's.xml']])],
        ['xl/s.xml', worksheetXml('<row><c><v>1</v></c></row>')],
        ['XL/S.xml', worksheetXml('<row><c><v>2</v></c></row>')],
      ]);
      assert.deepStrictEqual(readXlsx(twice)[0].rows, [['1']]);
    });

    it('refuses a DOCTYPE, so its entities are never expanded', () => {
      const bomb = '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><worksheet><sheetData><row><c t="str"><v>&b;</v></c></row></sheetData></worksheet>';
      refuses(buildXlsx([{ name: 'S', rows: [] }], { parts: { 'xl/worksheets/sheet1.xml': bomb } }));
    });

    it('refuses a locked file with its own message', () => {
      const locked = Buffer.from(good);
      locked[locked.lastIndexOf('xl/workbook.xml') - 46 + 8] |= 1;
      refuses(locked, /password/);
    });

    it('refuses a part that does not have the size the zip says', () => {
      const bytes = Buffer.from(good);
      bytes[bytes.lastIndexOf('xl/workbook.xml') - 46 + 24] ^= 1;
      refuses(bytes);
    });

    describe('with zip64 fields', () => {
      const UNSAFE = 2n ** 53n;
      const wide = (change: (bytes: Buffer, at: { extra: number; record: number; locator: number; end: number }) => void): Buffer => {
        const bytes = Buffer.from(buildXlsx([{ name: 'S', rows: [['AAA', 1]] }], { zip: { zip64: 'end' } }));
        const end = bytes.length - 22;
        // The zip64 field of xl/workbook.xml comes after its name and another field of 9 bytes.
        change(bytes, { extra: bytes.lastIndexOf('xl/workbook.xml') + 15 + 9, record: end - 76, locator: end - 20, end });
        return bytes;
      };

      it('refuses values that are missing, too big or point outside the file', () => {
        assert.deepStrictEqual(readXlsx(wide(() => undefined)), [{ name: 'S', rows: [['AAA', '1']] }], 'fine when nothing is changed');
        for (const field of [0, 8, 16]) {
          for (const value of [UNSAFE, 2n ** 64n - 1n, BigInt(Number.MAX_SAFE_INTEGER), 1_000_000n]) refuses(wide((b, { extra }) => b.writeBigUInt64LE(value, extra + 4 + field)));
        }
        refuses(wide((b, { extra }) => b.writeUInt16LE(2, extra)));
        refuses(wide((b, { extra }) => b.writeUInt16LE(16, extra + 2)));
        refuses(wide((b, { extra }) => b.writeUInt16LE(0, extra + 2)));
        refuses(wide((b, { extra }) => b.writeUInt16LE(0xffff, extra - 7)));
      });

      it('refuses an end record that is missing, broken or at odds with the ordinary one', () => {
        refuses(wide((b, { locator }) => b.writeUInt32LE(0, locator)));
        refuses(wide((b, { record }) => b.writeUInt32LE(0, record)));
        for (const value of [UNSAFE, 1_000_000n, 0n]) refuses(wide((b, { locator }) => b.writeBigUInt64LE(value, locator + 8)));
        for (const field of [32, 48]) {
          for (const value of [UNSAFE, BigInt(Number.MAX_SAFE_INTEGER), 1_000_000n]) refuses(wide((b, { record }) => b.writeBigUInt64LE(value, record + field)));
        }
        refuses(wide((b, { end }) => b.writeUInt16LE(3, end + 10)));
        refuses(wide((b, { end }) => b.writeUInt32LE(3, end + 16)));
        const ordinary = Buffer.from(good);
        ordinary.writeUInt32LE(0xffffffff, good.length - 6);
        refuses(ordinary);
      });

      it('has the same limit on what it unpacks to', () => {
        const big = Buffer.alloc(25 * 1024 * 1024, 0x20);
        refuses(buildXlsx([{ name: 'S', rows: [] }], { zip: { zip64: 'end' }, parts: { 'xl/worksheets/sheet1.xml': big } }), /too much/);
      }).timeout(20_000);
    });

    it('stops at a zip bomb, in one part or spread over many', () => {
      const big = Buffer.alloc(25 * 1024 * 1024, 0x20);
      refuses(buildXlsx([{ name: 'S', rows: [] }], { parts: { 'xl/worksheets/sheet1.xml': big } }), /too much/);
      const part = worksheetXml(' '.repeat(1024 * 1024));
      const sheets = Array.from({ length: 80 }, (_, i) => ({ name: `S${i}`, rows: [] }));
      const same = relations([...sheets.map((_, i): [string, string, string] => [`rId${i + 1}`, 'worksheet', 'worksheets/sheet1.xml'])]);
      refuses(buildXlsx(sheets, { parts: { 'xl/worksheets/sheet1.xml': part, 'xl/_rels/workbook.xml.rels': same } }), /too much/);
    }).timeout(20_000);

    it('limits sheets, rows, and cells that only a far column asks for', () => {
      const book = (xml: string): Uint8Array => buildXlsx([{ name: 'S', rows: [] }], { parts: { 'xl/worksheets/sheet1.xml': worksheetXml(xml) } });
      refuses(buildXlsx(Array.from({ length: 201 }, (_, i) => ({ name: `S${i}`, rows: [] }))), /too much/);
      refuses(book('<row><c><v>1</v></c></row>'.repeat(200_001)), /too much/);
      refuses(book('<row><c r="XFD1"><v>1</v></c></row>'.repeat(400)), /too much/);
      assert.deepStrictEqual(readXlsx(book('<row><c><v>1</v></c><c r="ZZZ1"><v>1</v></c></row>'))[0].rows, [['1']]);
    });

    it('takes linear time on awkward XML', () => {
      const n = 3_000_000;
      const nasty = ['<'.repeat(n), `<a ${'b'.repeat(n)}>`, `<a ${'b '.repeat(n / 2)}/>`, `<a ${"b='' ".repeat(n / 5)}/>`, '&'.repeat(n), '&#'.repeat(n / 2), '<a>'.repeat(n / 3), `<a b="${'>'.repeat(n)}`, '_x00'.repeat(n / 4)];
      for (const xml of nasty) {
        const start = Date.now();
        try {
          readXlsx(buildXlsx([{ name: 'S', rows: [] }], { zip: { store: true }, parts: { 'xl/worksheets/sheet1.xml': worksheetXml(`<row><c t="str"><v>${xml}</v></c></row>`) } }));
        } catch (e) {
          assert.ok(e instanceof ImportFileError, String(e));
        }
        assert.ok(Date.now() - start < 1500, `${xml.slice(0, 12)}: ${Date.now() - start} ms`);
      }
    }).timeout(20_000);
  });

  it('has plenty of room for a real portfolio', () => {
    const wide = Array.from({ length: 5_000 }, (_, i) => [`SYM${i}`, `INE${100_000 + i}A01`, `Sample Company Number ${i} Limited`, ...Array.from({ length: 12 }, (_, k) => (i + 1) * (k + 1) * 1.37)]);
    let unpacked = 0;
    for (const inlineStrings of [false, true]) {
      const book = buildXlsx([{ name: 'S', rows: wide }], { inlineStrings, zip: { store: true } });
      assert.strictEqual(readXlsx(book)[0].rows.length, 5_000);
      unpacked = Math.max(unpacked, book.length);
    }
    assert.ok(unpacked < 6 * 1024 * 1024, `a quarter of the limit, not ${unpacked} bytes`);
  }).timeout(20_000);

  it('reads a large workbook quickly', () => {
    const many = Array.from({ length: 50_000 }, (_, i) => [`SYM${i % 500}`, i, i * 1.1, 'Common stock', 45352]);
    const book = buildXlsx([{ name: 'S', rows: many }], { columnFormats: { 4: 'dd-mm-yyyy' } });
    const start = Date.now();
    const [sheet] = readXlsx(book);
    const ms = Date.now() - start;
    assert.strictEqual(sheet.rows.length, 50_000);
    assert.deepStrictEqual(sheet.rows[3], ['SYM3', '3', '3.3', 'Common stock', '2024-03-01']);
    assert.ok(ms < 2000, `took ${ms} ms`);
  }).timeout(20_000);
});
