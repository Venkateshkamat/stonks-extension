import { inflateRawSync } from 'zlib';
import { ImportFileError, MAX_CELLS, MAX_ROWS, tooLargeError } from './fileError';
import { Sheet } from './types';

/** All parts of a workbook together may unpack to this much (5,000 holdings take about 3 MB); a "zip bomb" stops here. */
const MAX_UNPACKED_BYTES = 24 * 1024 * 1024;
const MAX_SHEETS = 200;
/** Excel's own limit (column XFD). */
const MAX_COLUMNS = 16_384;

function damagedError(): ImportFileError {
  return new ImportFileError('This Excel file is damaged or incomplete. Open it in Excel, save it again and retry.');
}

/**
 * Reads the visible sheets of an .xlsx workbook, in their order, as trimmed text. Formulas give their saved result, errors
 * give '', dates give YYYY-MM-DD (without the time) and numbers lose their binary noise (2410.0400000000004 -> 2410.04).
 *
 * Rows without any filled cell are left out, as in parseCsv, so a row index always counts filled rows only. A row ends at
 * its last filled cell, so one row can be shorter than another. Throws an ImportFileError when the file cannot be read.
 */
export function readXlsx(bytes: Uint8Array): Sheet[] {
  try {
    return readWorkbook(new Zip(bytes));
  } catch (e) {
    // Offsets that point outside a broken file surface as range errors.
    throw e instanceof ImportFileError ? e : damagedError();
  }
}

// --- zip ---

interface ZipEntry {
  method: number;
  encrypted: boolean;
  packedSize: number;
  size: number;
  crc: number;
  headerOffset: number;
}

/** A 16 or 32 bit field with every bit set means "too big to fit here, see the zip64 field". */
const IN_ZIP64_16 = 0xffff;
const IN_ZIP64_32 = 0xffffffff;

/**
 * The files in a zip, by the central directory at its end: the sizes in front of each file may be missing.
 * Zip64 fields are read too: some tools (streaming writers in Java, for one) write them even for small workbooks.
 */
class Zip {
  private readonly buf: Buffer;
  private readonly entries = new Map<string, ZipEntry>();
  private budget = MAX_UNPACKED_BYTES;

  constructor(bytes: Uint8Array) {
    this.buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const { count, offset } = this.findDirectory();
    let pos = offset;
    // Every turn moves on by at least 46 bytes and fails at the end of the file, whatever the count claims.
    for (let i = 0; i < count; i++) {
      if (this.buf.readUInt32LE(pos) !== 0x02014b50) throw damagedError();
      const nameLength = this.buf.readUInt16LE(pos + 28);
      const extraLength = this.buf.readUInt16LE(pos + 30);
      const name = partKey(this.buf.toString('utf8', pos + 46, pos + 46 + nameLength));
      const extra = this.buf.subarray(pos + 46 + nameLength, pos + 46 + nameLength + extraLength);
      const [size, packedSize, headerOffset] = readZip64Extra(extra, [this.buf.readUInt32LE(pos + 24), this.buf.readUInt32LE(pos + 20), this.buf.readUInt32LE(pos + 42)]);
      if (!this.entries.has(name)) {
        this.entries.set(name, { method: this.buf.readUInt16LE(pos + 10), encrypted: (this.buf.readUInt16LE(pos + 8) & 1) === 1, packedSize, size, crc: this.buf.readUInt32LE(pos + 16), headerOffset });
      }
      pos += 46 + nameLength + extraLength + this.buf.readUInt16LE(pos + 32);
    }
  }

  /** Where the central directory starts and how many files it lists. */
  private findDirectory(): { count: number; offset: number } {
    const end = this.findEnd();
    const count = this.buf.readUInt16LE(end + 10);
    const offset = this.buf.readUInt32LE(end + 16);
    // The zip64 end record is found through a locator right in front of the ordinary end record.
    const locator = end - 20;
    if (locator < 0 || this.buf.readUInt32LE(locator) !== 0x07064b50) {
      if (offset === IN_ZIP64_32) throw damagedError();
      return { count, offset };
    }
    const record = readSafeUInt64(this.buf, locator + 8);
    if (record + 56 > locator || this.buf.readUInt32LE(record) !== 0x06064b50) throw damagedError();
    const wide = { count: readSafeUInt64(this.buf, record + 32), offset: readSafeUInt64(this.buf, record + 48) };
    // Two records that say different things: there is no telling which files are meant.
    if ((count !== IN_ZIP64_16 && count !== wide.count) || (offset !== IN_ZIP64_32 && offset !== wide.offset)) throw damagedError();
    return wide;
  }

  /** The end record sits before an optional comment of up to 65535 bytes. */
  private findEnd(): number {
    const last = this.buf.length - 22;
    for (let pos = last; pos >= 0 && pos >= last - 0xffff; pos--) {
      if (this.buf.readUInt32LE(pos) === 0x06054b50 && pos + 22 + this.buf.readUInt16LE(pos + 20) <= this.buf.length) return pos;
    }
    throw damagedError();
  }

  has(path: string): boolean {
    return this.entries.has(partKey(path));
  }

  /** The text of a part, or undefined when the zip has no such part. */
  text(path: string): string | undefined {
    const entry = this.entries.get(partKey(path));
    if (!entry) return undefined;
    if (entry.encrypted) throw new ImportFileError('This Excel file is locked with a password. Save it as .xlsx or CSV without a password.');
    const { headerOffset: at, packedSize, size, crc, method } = entry;
    if (this.buf.readUInt32LE(at) !== 0x04034b50) throw damagedError();
    const start = at + 30 + this.buf.readUInt16LE(at + 26) + this.buf.readUInt16LE(at + 28);
    if (start + packedSize > this.buf.length) throw damagedError();
    const packed = this.buf.subarray(start, start + packedSize);
    const data = method === 0 ? packed : method === 8 ? this.inflate(packed) : undefined;
    if (!data || data.length !== size) throw damagedError();
    this.budget -= data.length;
    if (this.budget <= 0) throw tooLargeError();
    // A single wrong bit can turn one price into another without breaking anything else.
    if (crc32(data) !== crc) throw damagedError();
    return new TextDecoder('utf-8').decode(data);
  }

  private inflate(packed: Buffer): Buffer {
    try {
      return inflateRawSync(packed, { maxOutputLength: this.budget });
    } catch (e) {
      throw (e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? tooLargeError() : damagedError();
    }
  }
}

/** Replaces each of the values (size, packed size, header offset) that is marked as too big by its 64 bit form in the extra field. */
function readZip64Extra(extra: Buffer, values: [number, number, number]): number[] {
  if (!values.includes(IN_ZIP64_32)) return values;
  let pos = 0;
  while (extra.readUInt16LE(pos) !== 1) pos += 4 + extra.readUInt16LE(pos + 2);
  const field = extra.subarray(pos + 4, pos + 4 + extra.readUInt16LE(pos + 2));
  // Only the values that are marked are there, in this order. Reading past the field throws, which means a damaged file.
  let at = 0;
  return values.map((value) => {
    if (value !== IN_ZIP64_32) return value;
    at += 8;
    return readSafeUInt64(field, at - 8);
  });
}

function readSafeUInt64(buf: Buffer, pos: number): number {
  const n = buf.readBigUInt64LE(pos);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw damagedError();
  return Number(n);
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

/** The checksum zips use. Node has its own only from version 22. */
function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ data[i]) & 0xff];
  return ~crc >>> 0;
}

/** Part names are compared without case, and some tools write them with backslashes or a leading slash. */
function partKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\//, '').toLowerCase();
}

// --- xml ---

interface XmlHandler {
  /** `name` comes without its namespace prefix; read `attributes` with parseAttributes. An empty tag is opened and closed. */
  open?(name: string, attributes: string): void;
  close?(name: string): void;
  text?(value: string): void;
}

/**
 * Walks through XML in one pass. Only the entities XML itself defines are replaced; a DOCTYPE, the only place that can
 * define others, is refused (Excel refuses it too). XML that stops halfway throws, so no rows go missing unnoticed.
 */
function walkXml(xml: string, handler: XmlHandler): void {
  let depth = 0;
  let pos = 0;
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    const textEnd = lt < 0 ? xml.length : lt;
    if (textEnd > pos) handler.text?.(decodeEntities(xml.slice(pos, textEnd)));
    if (lt < 0) break;
    if (xml.startsWith('<!--', lt)) {
      pos = after(xml, '-->', lt + 4);
    } else if (xml.startsWith('<![CDATA[', lt)) {
      pos = after(xml, ']]>', lt + 9);
      handler.text?.(xml.slice(lt + 9, pos - 3));
    } else if (xml[lt + 1] === '?') {
      pos = after(xml, '?>', lt + 2);
    } else if (xml[lt + 1] === '!') {
      throw damagedError();
    } else {
      const gt = tagEnd(xml, lt + 1);
      const closing = xml[lt + 1] === '/';
      const empty = !closing && xml[gt - 1] === '/';
      const from = closing ? lt + 2 : lt + 1;
      const to = empty ? gt - 1 : gt;
      let nameEnd = from;
      while (nameEnd < to && !isXmlSpace(xml.charCodeAt(nameEnd))) nameEnd++;
      const name = localName(xml.slice(from, nameEnd));
      if (!closing) {
        depth++;
        handler.open?.(name, xml.slice(nameEnd, to));
      }
      if (closing || empty) {
        depth--;
        handler.close?.(name);
      }
      pos = gt + 1;
    }
  }
  if (depth !== 0) throw damagedError();
}

function after(xml: string, marker: string, from: number): number {
  const at = xml.indexOf(marker, from);
  if (at < 0) throw damagedError();
  return at + marker.length;
}

/** The '>' that ends a tag; one inside an attribute value does not. */
function tagEnd(xml: string, from: number): number {
  for (let i = from; i < xml.length; i++) {
    const c = xml[i];
    if (c === '>') return i;
    if (c === '"' || c === "'") i = after(xml, c, i + 1) - 1;
  }
  throw damagedError();
}

function isXmlSpace(code: number): boolean {
  return code === 32 || code === 10 || code === 13 || code === 9;
}

function localName(name: string): string {
  return name.slice(name.indexOf(':') + 1);
}

function parseAttributes(source: string): Record<string, string | undefined> {
  const attributes: Record<string, string | undefined> = Object.create(null);
  let pos = 0;
  for (;;) {
    const equals = source.indexOf('=', pos);
    if (equals < 0) return attributes;
    const name = source.slice(pos, equals).trim();
    let open = equals + 1;
    while (isXmlSpace(source.charCodeAt(open))) open++;
    const quote = source[open];
    if (quote !== '"' && quote !== "'") throw damagedError();
    pos = after(source, quote, open + 1);
    if (!name.startsWith('xmlns')) attributes[localName(name)] = decodeEntities(source.slice(open + 1, pos - 1));
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (_, decimal, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()];
    const code = decimal ? parseInt(decimal, 10) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}

/** Excel writes characters XML cannot hold as _x000D_, and a literal _x as _x005F_x. */
function decodeCellText(s: string): string {
  return (s.includes('_x') ? s.replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))) : s).trim();
}

// --- workbook ---

interface Relation {
  /** Last part of the type address: 'worksheet', 'sharedStrings', 'styles'. */
  type: string;
  path: string;
}

interface CellContext {
  strings: string[];
  /** For each cell style, whether it shows a date. */
  dateStyles: boolean[];
  date1904: boolean;
  /** Rows and cells read so far, over all sheets. */
  used: { rows: number; cells: number };
}

function readWorkbook(zip: Zip): Sheet[] {
  const main = [...readRelations(zip, '').values()].find((r) => r.type === 'officeDocument')?.path ?? 'xl/workbook.xml';
  const xml = zip.text(main);
  let isWorkbook = false;
  let date1904 = false;
  const listed: Array<{ name: string; relation: string }> = [];
  if (xml !== undefined) {
    walkXml(xml, {
      open(tag, source) {
        if (tag === 'workbook') isWorkbook = true;
        if (tag === 'workbookPr') date1904 = /^(1|true)$/i.test(parseAttributes(source).date1904 ?? '');
        if (tag !== 'sheet') return;
        const { name, state, id } = parseAttributes(source);
        if (state === undefined || state === 'visible') listed.push({ name: name ?? '', relation: id ?? '' });
      },
    });
  }
  if (!isWorkbook) throw notWorkbookError(zip);
  if (listed.length > MAX_SHEETS) throw tooLargeError();

  const relations = readRelations(zip, main);
  const partOf = (type: string): string | undefined => {
    const path = [...relations.values()].find((r) => r.type === type)?.path;
    return path === undefined ? undefined : zip.text(path);
  };
  const context: CellContext = {
    strings: readSharedStrings(partOf('sharedStrings')),
    dateStyles: readDateStyles(partOf('styles')),
    date1904,
    used: { rows: 0, cells: 0 },
  };

  const sheets: Sheet[] = [];
  for (const { name, relation } of listed) {
    const target = relations.get(relation);
    // Chart sheets hold no cells.
    if (target && target.type !== 'worksheet') continue;
    const sheet = target && zip.text(target.path);
    // Better to stop than to import part of a portfolio without saying so.
    if (sheet === undefined) throw damagedError();
    sheets.push({ name, rows: readRows(sheet, context) });
  }
  return sheets;
}

/** Other documents are zips inside as well (Word, OpenDocument, Numbers); telling someone to unzip those would not help. */
function notWorkbookError(zip: Zip): ImportFileError {
  const isDocument = ['[Content_Types].xml', 'mimetype', 'Index/Document.iwa'].some((part) => zip.has(part));
  return new ImportFileError(isDocument ? 'This is not an Excel workbook. Save it as .xlsx or CSV and try again.' : 'This is a zip file. Unzip it first, then choose the CSV or Excel file inside.');
}

/** What a part refers to, by id. `part` is '' for the workbook file as a whole. */
function readRelations(zip: Zip, part: string): Map<string, Relation> {
  const slash = part.lastIndexOf('/') + 1;
  const folder = part.slice(0, slash);
  const relations = new Map<string, Relation>();
  walkXml(zip.text(`${folder}_rels/${part.slice(slash)}.rels`) ?? '', {
    open(tag, source) {
      if (tag !== 'Relationship') return;
      const { Id, Type, Target, TargetMode } = parseAttributes(source);
      if (Id === undefined || Target === undefined || TargetMode === 'External') return;
      relations.set(Id, { type: (Type ?? '').slice((Type ?? '').lastIndexOf('/') + 1), path: resolvePath(folder, Target) });
    },
  });
  return relations;
}

/** 'xl/' + 'worksheets/sheet1.xml', '../xl/styles.xml' or '/xl/styles.xml' -> a path from the top of the zip. */
function resolvePath(folder: string, target: string): string {
  const path: string[] = [];
  for (const step of (/^[/\\]/.test(target) ? target : folder + target).split(/[/\\]/)) {
    if (step === '..') path.pop();
    else if (step !== '' && step !== '.') path.push(step);
  }
  return path.join('/');
}

/** Collects the text of <t> elements, over all runs of a rich text, without the reading aids (<rPh>) of Asian text. */
class TextCollector {
  value = '';
  private inText = false;
  private inPhonetic = false;

  open(tag: string): void {
    if (tag === 'rPh') this.inPhonetic = true;
    if (tag === 't') this.inText = true;
  }

  close(tag: string): void {
    if (tag === 'rPh') this.inPhonetic = false;
    if (tag === 't') this.inText = false;
  }

  text(value: string): void {
    if (this.inText && !this.inPhonetic) this.value += value;
  }
}

function readSharedStrings(xml: string | undefined): string[] {
  const strings: string[] = [];
  let item = new TextCollector();
  walkXml(xml ?? '', {
    open(tag) {
      if (tag === 'si') item = new TextCollector();
      item.open(tag);
    },
    close(tag) {
      item.close(tag);
      if (tag === 'si') strings.push(decodeCellText(item.value));
    },
    text: (value) => item.text(value),
  });
  return strings;
}

function readDateStyles(xml: string | undefined): boolean[] {
  const customFormats = new Map<number, string>();
  const styles: boolean[] = [];
  let inCellStyles = false;
  walkXml(xml ?? '', {
    open(tag, source) {
      if (tag === 'cellXfs') inCellStyles = true;
      if (tag !== 'numFmt' && !(tag === 'xf' && inCellStyles)) return;
      const { numFmtId, formatCode } = parseAttributes(source);
      const id = Number(numFmtId ?? 0);
      if (tag === 'numFmt') {
        customFormats.set(id, formatCode ?? '');
      } else {
        const custom = customFormats.get(id);
        styles.push(custom === undefined ? isBuiltInDate(id) : isDateFormat(custom));
      }
    },
    close(tag) {
      if (tag === 'cellXfs') inCellStyles = false;
    },
  });
  return styles;
}

/** 18 to 21 and 45 to 47 show only a time. */
function isBuiltInDate(id: number): boolean {
  return (id >= 14 && id <= 17) || id === 22;
}

/** Whether a number format shows a day or a year, looking past quoted text, escaped characters and [Red] or [$-409]. */
function isDateFormat(code: string): boolean {
  // Excel allows 255 characters.
  const bare = code.slice(0, 255).replace(/"[^"]*"|[\\_*].|\[[^\]]*\]/g, '');
  return /[yd]/i.test(bare.split(';')[0]);
}

function readRows(xml: string, context: CellContext): string[][] {
  const { used } = context;
  const rows: string[][] = [];
  let inData = false;
  let row: string[] = [];
  let column = -1;
  let type = 'n';
  let style = 0;
  let inValue = false;
  let value = '';
  let inline = new TextCollector();
  walkXml(xml, {
    open(tag, source) {
      if (tag === 'sheetData') inData = true;
      if (!inData) return;
      if (tag === 'row') {
        row = [];
        column = -1;
      } else if (tag === 'c') {
        const { r, t, s } = parseAttributes(source);
        column = columnIndex(r) ?? column + 1;
        type = t ?? 'n';
        style = Number(s ?? 0);
        value = '';
        inline = new TextCollector();
      } else if (tag === 'v') {
        inValue = true;
      } else {
        inline.open(tag);
      }
    },
    close(tag) {
      if (tag === 'sheetData') inData = false;
      if (!inData) return;
      if (tag === 'v') {
        inValue = false;
      } else if (tag === 'c') {
        const text = cellText(type, style, value, inline.value, context);
        if (text === '' || column >= MAX_COLUMNS) return;
        // Counted before the gap is filled: a few bytes can ask for thousands of cells.
        used.cells += Math.max(0, column + 1 - row.length);
        if (used.cells > MAX_CELLS) throw tooLargeError();
        while (row.length < column) row.push('');
        row[column] = text;
      } else if (tag === 'row') {
        if (row.length === 0) return;
        rows.push(row);
        row = [];
        if (++used.rows > MAX_ROWS) throw tooLargeError();
      } else {
        inline.close(tag);
      }
    },
    text(text) {
      if (inValue) value += text;
      else inline.text(text);
    },
  });
  return rows;
}

/** 'BC12' -> 54; undefined when there is no usable reference, which means "the next cell". */
function columnIndex(reference: string | undefined): number | undefined {
  const letters = /^\$?([A-Z]{1,3})\$?\d/i.exec(reference ?? '')?.[1];
  if (!letters) return undefined;
  let n = 0;
  for (const letter of letters.toUpperCase()) n = n * 26 + letter.charCodeAt(0) - 64;
  return n - 1;
}

function cellText(type: string, style: number, value: string, inline: string, context: CellContext): string {
  switch (type) {
    case 's': {
      if (value.trim() === '') return '';
      const text = context.strings[Number(value)];
      // The cell has a text that is not there: a blank would hide that.
      if (text === undefined) throw damagedError();
      return text;
    }
    case 'inlineStr':
    case 'str':
      return decodeCellText(inline || value);
    case 'b':
      return value.trim() === '' ? '' : value.trim() === '1' ? 'TRUE' : 'FALSE';
    case 'e':
      return '';
    case 'd':
      return value.trim().replace(/^(\d{4}-\d{2}-\d{2})T.*$/, '$1');
    default: {
      const raw = value.trim();
      const n = Number(raw);
      if (raw === '' || !Number.isFinite(n)) return raw;
      return (context.dateStyles[style] ? serialToDay(n, context.date1904) : undefined) ?? plainNumber(raw, n);
    }
  }
}

const DAY_MS = 86_400_000;
/** 9999-12-31, the last day Excel knows. */
const LAST_SERIAL = 2_958_465;

/** Excel counts days, from 1900 or (old Mac workbooks) from 1904. Undefined for a number that is no day. */
function serialToDay(serial: number, date1904: boolean): string | undefined {
  // A hair more, so that midnight stored as 45291.99999999999 is not the day before.
  const days = Math.floor(serial + 1e-7);
  if (days < (date1904 ? 0 : 1) || days > LAST_SERIAL) return undefined;
  // Excel believes 1900 had a 29 February (day 60), so the days before it are one off.
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, days < 60 ? 31 : 30);
  return new Date(epoch + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * A number rounded to the 15 digits Excel itself keeps, which removes binary noise. Very small and very large ones keep
 * an exponent (1.2e-7), which parseAmount reads.
 */
function plainNumber(raw: string, n: number): string {
  return /^-?\d+$/.test(raw) ? raw : String(Number(n.toPrecision(15)));
}
