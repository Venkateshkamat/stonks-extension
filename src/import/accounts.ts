/** An account as a file names it. Both parts are optional; the number is only ever used for its last digits. */
export interface AccountRef {
  name?: string;
  number?: string;
}

const MAX_LABEL = 60;
const NOT_A_DIGIT = /\P{Nd}+/gu;
const EMAIL = /[^\s@,;:<>()"']+@[^\s@,;<>()"']+/gu;

/** A price with cents (150.25). A decimal point before two digits does not group an account number. */
const AMOUNT = '(?<![\\d.,])\\d{1,4}\\.\\d{2}(?![\\d.,])';
const AMOUNTS = new RegExp(`(${AMOUNT})`, 'u');
const MONTH = '(?:JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUNE?|JULY?|AUG(?:UST)?|SEP(?:T(?:EMBER)?)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)';
/** What has many digits in the name of a security and is no account number. Each is kept as it is. */
const HARMLESS = new RegExp(
  `(${[
    // 0.00000% in a T-bill's name, prices and strikes
    AMOUNT,
    '(?<![\\d.,])\\d{1,3}(?:\\.\\d+)? ?%',
    '(?:[$₹]|\\bRs\\.?) ?(?:\\d{1,3}(?:,\\d{2,3})+|\\d{1,6})(?:\\.\\d+)?(?!\\d)',
    // dates
    '(?<![\\d/-])(?:0?[1-9]|1[0-2])/(?:0?[1-9]|[12]\\d|3[01])/(?:(?:19|20)\\d\\d|\\d\\d)(?![\\d/])',
    '(?<![\\d-])(?:19|20)\\d\\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])(?![\\d-])',
    // day first; a separator followed by a digit would make it part of a longer number, a full stop does not
    ...['/', '-', '\\.'].map((sep) => `(?<!\\d[/.-]?)(?:0?[1-9]|[12]\\d|3[01])${sep}(?:0?[1-9]|1[0-2])${sep}(?:19|20)\\d\\d(?![/.-]?\\d)`),
    `\\b${MONTH}\\.? \\d{1,2},? (?:20\\d\\d|'\\d\\d)(?!\\d)`,
    `\\b\\d{1,2} ?${MONTH} ?'?(?:20)?\\d\\d(?!\\d)`,
    // options (AAPL250620C240, NIFTY24DEC24500CE), Indian government securities (736GS2052, 364D120325) and ISINs
    '\\b[A-Z.]{1,6}\\d? *\\d\\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])[CP]\\d{1,8}(?!\\d)',
    '\\b[A-Z&]{2,15}\\d{2}(?:[A-Z]{3}|[1-9OND]\\d\\d)\\d*(?:CE|PE|FUT)\\b',
    '\\b\\d{2,4}(?:GS|D)\\d{4,6}\\b',
    '\\b(?:IN[EF0-9]|US\\d)[A-Z0-9]{8}\\d\\b',
  ].join('|')})`,
  'giu',
);
const WORD = /[\p{L}\p{Nd}]+/gu;
/** Five or more digits, however they are grouped (1234 - 5678, 1.234.567): long enough to be an account number. */
const LONG_NUMBER = /\p{Nd}(?:[^\p{L}\p{Nd}]{0,5}\p{Nd}){4,}/gu;

/**
 * Cuts everything that could identify an account or a person's papers down to four digits: long numbers, and client IDs
 * or tax numbers that mix letters and digits (AB1234, ABCDE1234F). E-mail addresses are dropped. What `keep` matches
 * stays; it must capture, so that the split keeps it, as the odd parts.
 */
function mask(text: string, keep: RegExp): string {
  const parts = oneLine(text).replace(EMAIL, '').split(keep);
  return parts.map((part, i) => (i % 2 === 1 ? part : maskPart(part))).join('').replace(/\s+/g, ' ').trim();
}

function maskPart(part: string): string {
  return part
    .replace(WORD, (word) => (/\p{L}/u.test(word) && Array.from(word.replace(NOT_A_DIGIT, '')).length >= 4 ? lastDigits(word)! : word))
    .replace(LONG_NUMBER, (number) => lastDigits(number)!)
    .replace(/…{2,}/g, '…');
}

/** The name of an account or a broker. It is stored and synced, so nothing but a price stays. */
export function safeName(text: string, max = MAX_LABEL): string {
  return cut(mask(text, AMOUNTS), max);
}

/**
 * What tells an account apart in the portfolio: the last digits of its number, then its name. It depends on the account
 * alone, never on which others are in the file, so that the next import finds the same holdings again. Holdings are
 * synced between the user's computers, so a full account number must never get in here, not even as a part of the name.
 */
export function accountLabel(name?: string, number?: string): string | undefined {
  return cut([lastDigits(number), safeName(name ?? '')].filter(Boolean).join(' '), MAX_LABEL) || undefined;
}

/** Labels for all accounts of one file, in the same order. Those that would be the same are numbered: (2), (3). */
export function accountLabels(accounts: readonly AccountRef[]): Array<string | undefined> {
  const used = new Set<string>();
  return accounts.map(({ name, number }) => {
    const label = accountLabel(name, number);
    if (label === undefined) return undefined;
    let unique = label;
    for (let n = 2; used.has(unique.toLowerCase()); n++) unique = `${cut(label, MAX_LABEL - ` (${n})`.length)} (${n})`;
    used.add(unique.toLowerCase());
    return unique;
  });
}

/**
 * Text from a file, such as the description of a security, made fit to show: one line, not too long, and without anything
 * that could be an account number. Dates, prices, option codes and ISINs stay readable.
 */
export function safeText(text: string, max = 80): string {
  return cut(mask(text, HARMLESS), max);
}

/** 'X12-345678' -> '…5678' */
function lastDigits(number = ''): string | undefined {
  const digits = Array.from(number.replace(NOT_A_DIGIT, ''));
  return digits.length > 0 ? `…${digits.slice(-4).join('')}` : undefined;
}

/** Only the start of a very long cell is looked at. */
function oneLine(text: string): string {
  return text.slice(0, 1000).replace(/\s+/g, ' ').trim();
}

function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text;
}

/** The digits that accountLabel puts in front of a name, or that are the whole label of an account without one. */
const LEADING_DIGITS = /^…\p{Nd}{1,4}(?: |$)/u;

/**
 * Whether two labels can mean one account. They do when they are equal, and when one file has the number of the account
 * and the other left it out. Two different numbers are two accounts, and no label matches only no label.
 */
export function sameAccount(a?: string, b?: string): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const [restA, restB] = [a.replace(LEADING_DIGITS, ''), b.replace(LEADING_DIGITS, '')];
  return (restA === a) !== (restB === b) && restA === restB;
}
