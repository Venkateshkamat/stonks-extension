import { deflateRawSync } from 'zlib';

/** Builds .xlsx files in memory, so that tests need no binary fixtures. */

export interface SheetInput {
  name: string;
  /** null leaves the cell out of the file, as Excel does with an empty cell. */
  rows: Array<Array<string | number | null>>;
  hidden?: boolean;
}

export interface XlsxOptions {
  /** Number format of the numeric cells of a column (0-based), e.g. { 3: 'dd-mmm-yyyy' }. */
  columnFormats?: Record<number, string>;
  /** Write text into the cells instead of a shared list. */
  inlineStrings?: boolean;
  date1904?: boolean;
  /** Replace or add parts by path, or leave one out with null. */
  parts?: Record<string, string | Uint8Array | null>;
  zip?: ZipOptions;
}

export interface ZipOptions {
  /** Store the parts without compressing them. */
  store?: boolean;
  /** Leave the sizes out of the local headers and write them after the data, as streaming writers do. */
  dataDescriptor?: boolean;
  comment?: string;
  /**
   * Write zip64 fields though nothing needs them, as some tools do: only the sizes of each part, also where each part
   * starts ('entries'), or all of that and the zip64 end record too ('end').
   */
  zip64?: 'sizes' | 'entries' | 'end';
}

export function buildXlsx(sheets: SheetInput[], options: XlsxOptions = {}): Uint8Array {
  const strings: string[] = [];
  const formats = Object.entries(options.columnFormats ?? {});
  const styleOf = new Map(formats.map(([column], i) => [Number(column), i + 1]));

  const cell = (value: string | number | null, row: number, column: number): string => {
    if (value === null) return '';
    const ref = `${columnName(column)}${row + 1}`;
    if (typeof value === 'number') {
      const style = styleOf.get(column);
      return `<c r="${ref}"${style === undefined ? '' : ` s="${style}"`}><v>${value}</v></c>`;
    }
    if (options.inlineStrings) return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
    let index = strings.indexOf(value);
    if (index < 0) index = strings.push(value) - 1;
    return `<c r="${ref}" t="s"><v>${index}</v></c>`;
  };

  const parts: Record<string, string | Uint8Array | null> = {
    '[Content_Types].xml': xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'),
    '_rels/.rels': relations([['rId1', 'officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': xml(
      `<workbook ${MAIN} xmlns:r="${RELATIONS}"><workbookPr${options.date1904 ? ' date1904="1"' : ''}/><sheets>` +
        sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`).join('') +
        '</sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': relations([
      ...sheets.map((_, i): Relation => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]),
      ['rIdStyles', 'styles', 'styles.xml'],
      ['rIdStrings', 'sharedStrings', 'sharedStrings.xml'],
    ]),
    'xl/styles.xml': xml(
      `<styleSheet ${MAIN}><numFmts count="${formats.length}">` +
        formats.map(([, code], i) => `<numFmt numFmtId="${164 + i}" formatCode="${escapeXml(code)}"/>`).join('') +
        '</numFmts><cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/>' +
        formats.map((_, i) => `<xf numFmtId="${164 + i}" applyNumberFormat="1"/>`).join('') +
        '</cellXfs></styleSheet>',
    ),
  };
  sheets.forEach((sheet, i) => {
    const rows = sheet.rows.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => cell(value, r, c)).join('')}</row>`);
    parts[`xl/worksheets/sheet${i + 1}.xml`] = worksheetXml(rows.join(''));
  });
  parts['xl/sharedStrings.xml'] = sharedStringsXml(strings.map((s) => `<t xml:space="preserve">${escapeXml(s)}</t>`));

  const entries = Object.entries({ ...parts, ...options.parts }).filter((e): e is [string, string | Uint8Array] => e[1] !== null);
  return buildZip(entries, options.zip);
}

/** A sheet part from hand-written <row> elements. */
export function worksheetXml(rows: string): string {
  return xml(`<worksheet ${MAIN}><sheetData>${rows}</sheetData></worksheet>`);
}

/** The shared strings part from the hand-written insides of its <si> elements. */
export function sharedStringsXml(items: string[]): string {
  return xml(`<sst ${MAIN}>${items.map((item) => `<si>${item}</si>`).join('')}</sst>`);
}

const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
type Relation = [id: string, type: string, target: string];

export function relations(list: Relation[]): string {
  const items = list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${RELATIONS}/${type}" Target="${target}"/>`);
  return xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join('')}</Relationships>`);
}

function xml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}`;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function columnName(index: number): string {
  return (index >= 26 ? columnName(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + (index % 26));
}

export function buildZip(entries: Array<[name: string, data: string | Uint8Array]>, options: ZipOptions = {}): Uint8Array {
  const body: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.from(content);
    const packed = options.store ? data : deflateRawSync(data);
    const nameBytes = Buffer.from(name);
    // The fields that the local header and the central directory share: version, flags, method, time, date, CRC, sizes, lengths.
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(options.dataDescriptor ? 8 : 0, 2);
    shared.writeUInt16LE(options.store ? 0 : 8, 4);
    shared.writeUInt16LE(0x21, 8);
    shared.writeUInt32LE(crc32(data), 10);
    shared.writeUInt32LE(packed.length, 14);
    shared.writeUInt32LE(data.length, 18);
    shared.writeUInt16LE(nameBytes.length, 22);
    const crc = Buffer.from(shared.subarray(10, 14));
    let sizes: Buffer = Buffer.from(shared.subarray(14, 22));
    let localExtra: Buffer = Buffer.alloc(0);
    let extra: Buffer = Buffer.alloc(0);
    const wideOffset = options.zip64 === 'entries' || options.zip64 === 'end';
    if (options.zip64) {
      sizes = Buffer.concat([uint64(packed.length), uint64(data.length)]);
      const inExtra = [uint64(data.length), uint64(packed.length)];
      localExtra = extraField(1, inExtra);
      // Another field first: readers have to look for the zip64 one.
      extra = Buffer.concat([extraField(0x5455, [Buffer.alloc(5)]), extraField(1, wideOffset ? [...inExtra, uint64(offset)] : inExtra)]);
      shared.fill(0xff, 14, 22);
    }
    const local = Buffer.from(shared);
    if (options.dataDescriptor) local.fill(0, 10, 22);
    local.writeUInt16LE(localExtra.length, 24);
    shared.writeUInt16LE(extra.length, 24);
    const descriptor = options.dataDescriptor ? [uint32(0x08074b50), crc, sizes] : [];
    const chunk = Buffer.concat([uint32(0x04034b50), local, nameBytes, localExtra, packed, ...descriptor]);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(wideOffset ? 0xffffffff : offset, 10);
    directory.push(uint32(0x02014b50), Buffer.from([20, 0]), shared, rest, nameBytes, extra);
    body.push(chunk);
    offset += chunk.length;
  }
  const directorySize = directory.reduce((sum, b) => sum + b.length, 0);
  const comment = Buffer.from(options.comment ?? '');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  const wideEnd: Buffer[] = [];
  if (options.zip64 === 'end') {
    end.fill(0xff, 8, 20);
    const count = uint64(entries.length);
    wideEnd.push(uint32(0x06064b50), uint64(44), Buffer.from([45, 0, 45, 0]), Buffer.alloc(8), count, count, uint64(directorySize), uint64(offset));
    wideEnd.push(uint32(0x07064b50), uint32(0), uint64(offset + directorySize), uint32(1));
  }
  return new Uint8Array(Buffer.concat([...body, ...directory, ...wideEnd, end, comment]));
}

function extraField(id: number, content: Buffer[]): Buffer {
  const data = Buffer.concat(content);
  const head = Buffer.alloc(4);
  head.writeUInt16LE(id, 0);
  head.writeUInt16LE(data.length, 2);
  return Buffer.concat([head, data]);
}

function uint64(n: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

function uint32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let crc = n;
  for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});

function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (const byte of data) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return ~crc >>> 0;
}
