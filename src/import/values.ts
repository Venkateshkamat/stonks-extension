import { isRealDate } from '../validation';

/** Longer than any amount or date; keeps odd cells away from the patterns below. */
const MAX_CELL_LENGTH = 64;

const CURRENCY = '(US\\$|\\$|₹|Rs\\.?|INR|USD)?';
/** Plain (1234.5), western groups (1,234,567.8) or Indian groups (12,34,567.8), with an optional exponent. */
const NUMBER = '((?:\\d+|[1-9]\\d{0,2}(?:,\\d{3})+|[1-9]\\d{0,2}(?:,\\d{2})*,\\d{3})(?:\\.\\d*)?(?:e[+-]?\\d{1,3})?|\\.\\d+(?:e[+-]?\\d{1,3})?)';
const SIGNED = new RegExp(`^([+-]?) ?${CURRENCY} ?([+-]?) ?${NUMBER} ?(INR|USD)?$`, 'i');
/** Accountants' negatives: (1,234.50), ($5.00), $(5.00). */
const BRACKETED = new RegExp(`^${CURRENCY} ?\\( ?${CURRENCY} ?${NUMBER} ?\\)$`, 'i');

/**
 * Reads an amount or quantity as brokers write them: $1,234.50, ₹2,41,004.00, Rs. 100, (1,234.50), -$5, $-250.00.
 * Anything else is undefined, including 'N/A', '--', '1.234,50' and '0,123' (a comma decimal is never guessed at), and
 * amounts in a currency other than rupees or dollars, or in both ('₹5 USD'). A percentage is only read with `percent`: '12.5%' -> 12.5.
 */
export function parseAmount(cell: string, options: { percent?: boolean } = {}): number | undefined {
  let s = tidySpaces(cell).replace(/\u2212/g, '-');
  if (s.length > MAX_CELL_LENGTH) return undefined;
  if (options.percent) s = s.replace(/ ?%(?=\)?$)/, '');

  let negative = true;
  let match = BRACKETED.exec(s);
  let [, currency, otherCurrency, digits] = match ?? [];
  if (!match) {
    match = SIGNED.exec(s);
    if (!match) return undefined;
    const [, sign, before, innerSign, number, behind] = match;
    if (sign && innerSign) return undefined;
    negative = sign === '-' || innerSign === '-';
    [currency, otherCurrency, digits] = [before, behind, number];
  }
  if (currency && otherCurrency && isRupee(currency) !== isRupee(otherCurrency)) return undefined;
  const n = Number(digits.replace(/,/g, ''));
  if (!Number.isFinite(n)) return undefined;
  return negative && n !== 0 ? -n : n;
}

function isRupee(currency: string): boolean {
  return /^(₹|Rs|INR)/i.test(currency);
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** A time after the date, with or without a zone. It is dropped: the day is taken as the file writes it. */
const TIME = '(?:(?:T|,? )\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?: ?[AP]M)?(?: ?(?:Z|[A-Z]{3,4}|[+-]\\d{2}:?\\d{2}))?)?';
const YEAR_FIRST = new RegExp(`^(\\d{4})([-/])(\\d{1,2})\\2(\\d{1,2})${TIME}$`, 'i');
const MONTH_FIRST = new RegExp(`^(\\d{1,2})/(\\d{1,2})/(\\d{4}|\\d{2})${TIME}$`, 'i');
const DAY_FIRST = new RegExp(`^(\\d{1,2})([-/.])(\\d{1,2})\\2(\\d{4}|\\d{2})${TIME}$`, 'i');
const DAY_MONTH_NAME = new RegExp(`^(\\d{1,2})[- ]([a-z]{3,9})\\.?,?[- ](\\d{4}|\\d{2})${TIME}$`, 'i');
const MONTH_NAME_DAY = new RegExp(`^([a-z]{3,9})\\.?[- ](\\d{1,2})(?:, ?|[- ])(\\d{4}|\\d{2})${TIME}$`, 'i');

/**
 * Reads a date as YYYY-MM-DD: 2024-03-01 (also with a time), 3/1/2024, 3/1/24, 01-Mar-2024, Mar 1, 2024, Mar-01-2024.
 * Numbers with slashes are month first, as US brokers write them. With `dayFirst` they are day first instead, and dashes
 * and dots are accepted too (01-03-2024); without it such a date is undefined, because its order is not known.
 */
export function parseDay(cell: string, options: { dayFirst?: boolean } = {}): string | undefined {
  const s = tidySpaces(cell);
  if (s.length > MAX_CELL_LENGTH) return undefined;
  let m = YEAR_FIRST.exec(s);
  if (m) return day(m[1], Number(m[3]), m[4]);
  if (options.dayFirst) {
    m = DAY_FIRST.exec(s);
    if (m) return day(m[4], Number(m[3]), m[1]);
  } else {
    m = MONTH_FIRST.exec(s);
    if (m) return day(m[3], Number(m[1]), m[2]);
  }
  m = DAY_MONTH_NAME.exec(s);
  if (m) return day(m[3], monthNumber(m[2]), m[1]);
  m = MONTH_NAME_DAY.exec(s);
  if (m) return day(m[3], monthNumber(m[1]), m[2]);
  return undefined;
}

function day(year: string, month: number, dayOfMonth: string): string | undefined {
  // Two digits: 70 to 99 are the 1900s, the rest the 2000s.
  const y = year.length === 2 ? Number(year) + (Number(year) >= 70 ? 1900 : 2000) : Number(year);
  if (y < 1900) return undefined;
  const iso = `${y}-${String(month).padStart(2, '0')}-${dayOfMonth.padStart(2, '0')}`;
  return isRealDate(iso) ? iso : undefined;
}

/** 'Mar', 'march' and 'Sept' -> 3, 3 and 9; 0 when it is not a month. */
function monthNumber(name: string): number {
  return MONTHS.findIndex((month) => month.startsWith(name.toLowerCase())) + 1;
}

/**
 * A column title in the form used to compare titles. In this order: invisible characters are removed, every run of spaces
 * (also non-breaking ones and line breaks) becomes one space, curly quotes become straight ones, the text is lower-cased,
 * and any . , : ; * ? ! at the end is dropped. Everything inside the title stays: 'Avg. cost ' -> 'avg. cost',
 * 'Qty.' -> 'qty', 'Today’s  Gain/Loss' -> "today's gain/loss", 'Price ($)' -> 'price ($)'.
 */
export function normalizeHeader(cell: string): string {
  const s = tidySpaces(cell.replace(/[\u200b-\u200d\u2060]/g, ''))
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .toLowerCase();
  let end = s.length;
  while (end > 0 && ' .,:;*?!'.includes(s[end - 1])) end--;
  return s.slice(0, end);
}

function tidySpaces(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}
