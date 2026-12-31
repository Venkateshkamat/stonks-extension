import { parseCsv } from './csv';
import { ImportFileError } from './fileError';
import { Sheet } from './types';
import { readXlsx } from './xlsx';

export { ImportFileError } from './fileError';

/** The largest file that is read: 10 MB. Holdings exports are a few hundred KB at most. */
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

/** No cell of a real export is longer. One huge text that many cells point to would freeze every step after this one. */
const MAX_CELL_LENGTH = 2_000;

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const EMPTY_ZIP = [0x50, 0x4b, 0x05, 0x06];
const OLE = [0xd0, 0xcf, 0x11, 0xe0];
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];

/**
 * Reads a file the user picked. What it is gets decided by its content, because brokers hand out CSV and web pages named
 * .xls and people rename files. A text file gives one sheet called `name`. Rows are as in parseCsv and readXlsx: trimmed
 * cells, blank rows left out. Throws an ImportFileError, with a message for the user, when there is nothing to read.
 */
export function readImportFile(name: string, bytes: Uint8Array): Sheet[] {
  if (bytes.length === 0) throw emptyError();
  if (bytes.length > MAX_IMPORT_BYTES) throw new ImportFileError('This file is larger than 10 MB. Export only your holdings and try again.');
  if (startsWith(bytes, OLE)) throw new ImportFileError('This is an old Excel file (.xls) or it is locked with a password. Open it in Excel and save it as .xlsx or CSV without a password.');
  if (startsWith(bytes, PDF)) throw new ImportFileError('This is a PDF, which cannot be imported. Export your holdings as CSV or Excel instead.');

  const isZip = startsWith(bytes, ZIP) || startsWith(bytes, EMPTY_ZIP);
  const sheets = isZip ? readXlsx(bytes) : [{ name, rows: parseCsv(readText(bytes)) }];
  if (sheets.every((sheet) => sheet.rows.length === 0)) throw emptyError();
  for (const { rows } of sheets) for (const row of rows) cutCells(row);
  return sheets;
}

function cutCells(row: string[]): void {
  row.forEach((cell, i) => {
    if (cell.length > MAX_CELL_LENGTH) row[i] = cell.slice(0, MAX_CELL_LENGTH).trimEnd();
  });
}

function readText(bytes: Uint8Array): string {
  const text = decode(bytes);
  if (text.includes('\0')) throw new ImportFileError('This file is not a CSV or Excel file. Export your holdings as CSV or .xlsx and try again.');
  // A tag at the very start: a table saved as a web page or as XML, usually named .xls. No CSV starts like this.
  if (/^\s*<[!?a-z]/i.test(text.slice(0, 1000))) throw new ImportFileError('This is a web page or XML file, even if its name says Excel. Open it in Excel and save it as .xlsx or CSV.');
  return text;
}

/** UTF-16 when it says so, else UTF-8, else the Windows code page that older exports use. */
function decode(bytes: Uint8Array): string {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (startsWith(bytes, [0xff, 0xfe])) return buf.toString('utf16le', 2);
  if (startsWith(bytes, [0xfe, 0xff])) {
    const even = buf.length - (buf.length % 2);
    return Buffer.from(buf.subarray(2, even)).swap16().toString('utf16le');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Not TextDecoder('windows-1252'): some Node versions read 0x80 to 0x9f as control characters.
    return buf.toString('latin1').replace(/[\x80-\x9f]/g, (c) => WINDOWS_1252[c.charCodeAt(0) - 0x80]);
  }
}

/** The characters at 0x80 to 0x9f, the only part of windows-1252 that differs from latin1. */
const WINDOWS_1252 = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ';

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  return signature.every((b, i) => bytes[i] === b);
}

function emptyError(): ImportFileError {
  return new ImportFileError('This file is empty.');
}
