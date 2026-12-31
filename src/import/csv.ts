import { MAX_CELLS, MAX_ROWS, tooLargeError } from './fileError';

const DELIMITERS = [',', ';', '\t'];
/** How many lines are looked at to find the delimiter: enough to get past the lines brokers put above the table. */
const SAMPLE_LINES = 100;
const NBSP = '\u00a0';

interface Cell {
  value: string;
  /** Where the delimiter, line break or end of the text after this cell is. */
  end: number;
}

/**
 * Reads CSV text (comma, semicolon or tab separated, found out from the text) into rows of trimmed cells.
 *
 * Rows without any filled cell are left out, as in readXlsx, so a row index always counts filled rows only.
 * Rows keep the width they have in the file, so one row can be shorter than another.
 *
 * A quote that is never closed must not swallow the rows after it: it is dropped, and its line is read as if it were not quoted.
 * Throws an ImportFileError when there are more rows or cells than any real export has.
 */
export function parseCsv(text: string): string[][] {
  const src = text.startsWith('\ufeff') ? text.slice(1) : text;
  const delimiter = detectDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let cells = 0;
  let pos = 0;
  for (;;) {
    const cell = readCell(src, pos, delimiter);
    row.push(cell.value);
    pos = cell.end + 1;
    if (src[cell.end] === delimiter) continue;
    if (row.some((c) => c !== '')) {
      rows.push(row);
      cells += row.length;
      if (rows.length > MAX_ROWS || cells > MAX_CELLS) throw tooLargeError();
    }
    row = [];
    // Between the two characters of a \r\n is one more blank row, left out like any other.
    if (cell.end >= src.length) return rows;
  }
}

function readCell(src: string, start: number, delimiters: string): Cell {
  let from = skipSpaces(src, start);
  if (src[from] === '"') {
    const quoted = readQuoted(src, from, delimiters);
    if (quoted) return quoted;
    from++;
  }
  const end = cellEnd(src, from, delimiters);
  return { value: src.slice(from, end).trim(), end };
}

/**
 * Reads the quoted cell that opens at `open`, or returns undefined when its quote is a stray one: never closed, or
 * "closed" on a later line by a quote that has text right after it, which is really the opening quote of another cell.
 * (Every quote passed over on the way is part of a "" pair, so reading the same stretch again cannot happen more than once.)
 */
function readQuoted(src: string, open: number, delimiters: string): Cell | undefined {
  let value = '';
  let from = open + 1;
  for (;;) {
    const quote = src.indexOf('"', from);
    if (quote < 0) return undefined;
    if (src[quote + 1] === '"') {
      value += src.slice(from, quote + 1);
      from = quote + 2;
      continue;
    }
    value += src.slice(from, quote);
    const after = skipSpaces(src, quote + 1);
    if (after >= src.length || isCellEnd(src[after], delimiters)) return { value: value.trim(), end: after };
    if (value.includes('\n') || value.includes('\r')) return undefined;
    // "Foo" Inc: keep what follows the closing quote rather than lose it.
    const end = cellEnd(src, after, delimiters);
    return { value: (value + src.slice(quote + 1, end)).trim(), end };
  }
}

/** Spaces only: a tab can be the delimiter. */
function skipSpaces(src: string, pos: number): number {
  while (src[pos] === ' ' || src[pos] === NBSP) pos++;
  return pos;
}

function isCellEnd(char: string, delimiters: string): boolean {
  return char === '\n' || char === '\r' || delimiters.includes(char);
}

function cellEnd(src: string, pos: number, delimiters: string): number {
  while (pos < src.length && !isCellEnd(src[pos], delimiters)) pos++;
  return pos;
}

/**
 * The delimiter found on the most lines; when two are on as many, the one found most often. A line counts for a tenth
 * when the delimiter could be ordinary punctuation there: always before a space or the end of the line or, for the comma,
 * inside a number (1,234.50). It counts in full after all when it has the delimiter two or more times and exactly as
 * often as the line before it, as in a table written with a space after every comma.
 */
function detectDelimiter(src: string): string {
  const any = DELIMITERS.join('');
  const found = DELIMITERS.map((delimiter) => ({ delimiter, weight: 0, times: 0 }));
  let onLine = DELIMITERS.map(() => ({ times: 0, clear: false }));
  let lineBefore = onLine;
  let sampled = 0;
  let pos = 0;
  while (pos <= src.length && sampled < SAMPLE_LINES) {
    const { end, value } = readCell(src, pos, any);
    const which = end < src.length ? DELIMITERS.indexOf(src[end]) : -1;
    pos = end + 1;
    if (which >= 0) {
      onLine[which].times++;
      const next = skipSpaces(src, pos);
      const inSentence = next > pos || next >= src.length || isCellEnd(src[next], '');
      const inNumber = src[end] === ',' && isDigit(src[end - 1]) && isDigit(src[pos]);
      if (!inSentence && !inNumber) onLine[which].clear = true;
      continue;
    }
    if (value !== '' || onLine.some((d) => d.times > 0)) {
      sampled++;
      onLine.forEach(({ times, clear }, d) => {
        if (times > 0) found[d].weight += clear || (times > 1 && times === lineBefore[d].times) ? 10 : 1;
        found[d].times += times;
      });
      lineBefore = onLine;
    }
    onLine = DELIMITERS.map(() => ({ times: 0, clear: false }));
  }
  return found.reduce((best, d) => (d.weight > best.weight || (d.weight === best.weight && d.times > best.times) ? d : best)).delimiter;
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9';
}
