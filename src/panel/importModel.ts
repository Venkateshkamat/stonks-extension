import { currencySymbol, formatMoney, formatPrice, formatQuantity } from '../format';
import { accountLabel, safeText } from '../import/accounts';
import { parseIsin } from '../import/brokers/instruments';
import { cellAt, HEADER_ROWS, isSingleCell } from '../import/brokers/table';
import { SUPPORTED_BROKERS, SupportedBroker } from '../import/interpret';
import {
  alsoByHand, COLUMN_FIELDS, columnCount, ColumnField, ColumnsState, columnsProblem, countOf, firstRows, importPlan, ImportPlan, ImportSession, ImportStep, notAmong, ReviewRow, ReviewState,
} from '../import/session';
import { ImportMode, SkippedRow, SkipReason } from '../import/types';
import { parseAmount, parseDay } from '../import/values';
import { NewHolding } from '../portfolio/store';
import { nativeCurrency, normalizeSymbol, symbolKey } from '../symbols';
import { Market, MARKETS } from '../types';
import { Cell, Column } from './model';

/** Serializable view model of the import screen. As in model.ts, every text and number is formatted here. */

export interface Choice<T = number> {
  value: T;
  label: string;
}

export interface ImportColumnsModel {
  sheets?: { value: number; options: Choice[] };
  headerRow?: { value: number; options: Choice[] };
  /** The titles of the file, for each of the fields. */
  titles: Choice[];
  fields: Array<{ field: ColumnField; label: string; value?: number }>;
  market: { value: Market; options: Array<Choice<Market>>; hint: string };
  broker: string;
  /** The first rows of the chosen columns; of all columns when the file has no titles, as nothing else tells them apart. */
  preview: { caption: string; columns: Column[]; rows: Cell[][] };
  /** Why the import cannot go on yet. */
  problem?: string;
}

export interface ImportRowModel {
  /** What the row is called in messages from the webview. */
  row: number;
  /** For the checkbox: "US:AAPL (ROTH IRA)". */
  label: string;
  ticked: boolean;
  /** What the file calls it, and quietly what Yahoo Finance does: the only way to see that a symbol is the right one. */
  name?: string;
  yahoo?: string;
  cells: Cell[];
  /** What to look at before importing this row. */
  hints: string[];
}

export interface ModeChoice {
  value: ImportMode;
  label: string;
  hints: string[];
  /** The holdings of this broker that are not among the rows to import. */
  gone?: string;
  /** Those in accounts the file does not seem to have. */
  warning?: string;
  /** What was typed by hand and will be there twice. */
  twice?: string;
}

export interface ImportReviewModel {
  notes: string[];
  /** What to look at in the table, and whether it can be checked again. */
  attention: string[];
  checkAgain: boolean;
  columns: Column[];
  rows: ImportRowModel[];
  leftOut: Array<{ label: string; account?: string; reason: string }>;
  /** What happens to the holdings that are there already. Empty when there are none. */
  modes: ModeChoice[];
  mode: ImportMode;
  notice?: string;
  selected: string;
  /** What the button does, in numbers. */
  button: string;
  canImport: boolean;
  saving: boolean;
}

export interface ImportModel {
  step: ImportStep;
  /** The webview builds the screen anew when `screen` changes, and moves the focus to its title when `visit` does. */
  visit: number;
  screen: string;
  rev: number;
  title: string;
  intro: string;
  error?: string;
  /** Ask whether the import can be given up. */
  leaving: boolean;
  reading: boolean;
  brokers?: readonly SupportedBroker[];
  /** The button that opens the file dialog, on the screens that have one. */
  choose?: string;
  columns?: ImportColumnsModel;
  progress?: { done: number; total: number; text: string };
  review?: ImportReviewModel;
}

export function buildImportModel(session: ImportSession, { hideAmounts }: { hideAmounts: boolean }): ImportModel {
  const { state: s, visit, layout, rev, reading } = session;
  const base = { step: s.step, visit, screen: `${visit}.${layout}.${hideAmounts}`, rev, reading, leaving: session.leaving !== undefined };
  switch (s.step) {
    case 'start':
      return {
        ...base,
        title: 'Import holdings',
        // The file is read where the extension runs, which can be another machine than the one in front of the user.
        intro: 'Choose the file you exported from your broker. The file itself is not sent anywhere: only symbols and ISINs are, to look up prices.',
        error: s.error,
        brokers: SUPPORTED_BROKERS,
        choose: 'Choose file',
      };
    case 'unsupported':
      return { ...base, title: 'This file cannot be imported', intro: s.message, choose: 'Choose another file' };
    case 'columns':
      return { ...base, title: 'Match the columns', intro: 'This file is not in a format that is known here. Choose which column holds what.', error: columnsError(s), columns: columnsModel(s, hideAmounts) };
    case 'checking':
      return { ...base, title: 'Checking symbols', intro: 'Making sure that there are prices for these holdings.', progress: { done: s.done, total: s.total, text: `Checking ${s.done} of ${countOf(s.total, 'symbol')}` } };
    case 'review': {
      const n = s.rows.filter((row) => row.item).length;
      const from = `Read from ${s.fileType === 'CSV' ? 'a CSV' : 'an Excel'} file.`;
      return {
        ...base,
        title: n > 0 ? `${countOf(n, 'holding')} from ${s.broker}` : `Nothing to import from ${s.broker}`,
        intro: n > 0 ? `${from} Nothing is saved until you choose Import.` : `${from} None of its rows can be imported. The list below says why.`,
        error: s.error,
        choose: n > 0 ? undefined : 'Choose another file',
        review: reviewModel(s, hideAmounts),
      };
    }
  }
}

// ---- matching columns ----

const FIELD_LABELS: Record<ColumnField, string> = {
  symbol: 'Symbol',
  isin: 'ISIN',
  quantity: 'Quantity',
  price: 'Purchase price per share',
  totalCost: 'Total cost',
  date: 'Purchase date (optional)',
  account: 'Account (optional)',
};
const MARKET_LABELS: Record<Market, string> = { NSE: 'NSE (India)', BSE: 'BSE (India)', US: 'US', CRYPTO: 'Crypto' };
const HIDDEN: Cell = { text: 'hidden', tone: 'muted' };
const NOTHING: Cell = { text: '--', tone: 'muted' };

const columnsError = ({ error, reason }: ColumnsState): string | undefined => (reason ? `${error} Most common reason: ${SHORT_REASONS[reason]}` : error);

function columnsModel(s: ColumnsState, hide: boolean): ImportColumnsModel {
  const { mapping: m, sheets } = s;
  const { rows } = sheets[m.sheet];
  const withData = sheets.flatMap((sheet, i) => (sheet.rows.length > 1 || i === m.sheet ? [{ value: i, label: masked(sheet.name, hide) || `Sheet ${i + 1}` }] : []));
  const currency = nativeCurrency(m.market);
  return {
    sheets: withData.length > 1 ? { value: m.sheet, options: withData } : undefined,
    headerRow: s.askHeaderRow ? { value: m.headerRow, options: [{ value: -1, label: 'There are no titles' }, ...rows.slice(0, HEADER_ROWS).map((row, i) => ({ value: i, label: rowLabel(row, i, hide) }))] } : undefined,
    titles: titles(s, hide),
    fields: COLUMN_FIELDS.map((field) => ({ field, label: FIELD_LABELS[field], value: m[field] })),
    market: { value: m.market, options: MARKETS.map((value) => ({ value, label: MARKET_LABELS[value] })), hint: `Prices are read as ${currency === 'INR' ? 'rupees' : 'US dollars'} (${currencySymbol(currency)}).` },
    broker: m.broker,
    preview: preview(s, hide),
    problem: columnsProblem(s),
  };
}

/** More columns than this are not worth a look in a preview. */
const MAX_PREVIEW_COLUMNS = 30;

function preview(s: ColumnsState, hide: boolean): ImportColumnsModel['preview'] {
  const { mapping: m, sheets } = s;
  const untitled = m.headerRow < 0;
  const fieldOf = (column: number): ColumnField | undefined => COLUMN_FIELDS.find((field) => m[field] === column);
  const shown = untitled ? Array.from({ length: Math.min(MAX_PREVIEW_COLUMNS, columnCount(s)) }, (_, i) => i) : COLUMN_FIELDS.flatMap((field) => m[field] ?? []);
  const data = sheets[m.sheet].rows.slice(m.headerRow + 1).filter((row) => !isSingleCell(row)).slice(0, 3);
  return {
    caption: untitled ? 'The first rows of the file' : shown.length === 0 ? 'The first rows show here once you choose a column.' : 'The first rows of the columns you chose',
    columns: shown.map((column) => {
      const field = fieldOf(column);
      const name = field && FIELD_LABELS[field].replace(' (optional)', '');
      return { label: untitled ? `Column ${column + 1}${name ? `: ${name}` : ''}` : name!, align: field && isNumber(field) ? 'right' : 'left' };
    }),
    rows: data.map((row) => shown.map((column) => previewCell(fieldOf(column), cellAt(row, column), m.market, hide, untitled))),
  };
}

const isNumber = (field: ColumnField): boolean => field === 'quantity' || field === 'price' || field === 'totalCost';

/** An amount inside a longer text: with a currency sign, with thousands separators or with decimals. */
const AMOUNT_IN_TEXT = /(?:[$₹€£]|\bRs\.?) ?-?\d[\d,]*(?:\.\d+)?|(?<![\d/.,-])-?(?:\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+\.\d+)(?![\d/]|[.,-]\d)/g;

/**
 * Text from the file for a title or a label: anything that could be an account number is cut to its last digits, while
 * dates, strikes and the like stay readable. Amounts in it go while amounts are hidden.
 */
function masked(text: string, hide: boolean, max = 40): string {
  return safeText(hide ? text.replace(AMOUNT_IN_TEXT, 'hidden') : text, max);
}

/** The titles the user chooses from. Titles are masked: the row can be one with an account number in it. */
function titles(s: ColumnsState, hide: boolean): Choice[] {
  const rows = firstRows(s);
  const header = s.mapping.headerRow < 0 ? [] : rows[0];
  // When the titles were only guessed, the row can be one of data: its amounts stay hidden.
  const names = Array.from({ length: columnCount(s) }, (_, i) => (hide && parseAmount(header[i] ?? '') !== undefined ? '' : masked(header[i] ?? '', hide)));
  return names.flatMap((name, i) => {
    if (!name) return rows.some((row) => row[i]) ? [{ value: i, label: `Column ${i + 1}` }] : [];
    return [{ value: i, label: names.filter((other) => other === name).length > 1 ? `${name} (column ${i + 1})` : name }];
  });
}

function rowLabel(row: readonly string[], i: number, hide: boolean): string {
  const words = row.filter((cell) => cell !== '' && parseAmount(cell) === undefined).slice(0, 4).map((cell) => masked(cell, hide, 80));
  return safeText([`Row ${i + 1}`, words.join(', ')].filter(Boolean).join(': '), 80);
}

/**
 * A cell that is nothing but a number of eight digits or more, as an account or phone number is, also after a
 * spreadsheet made it 123456789.0 or 12,345,678,901.
 */
function longNumber(cell: string): string | undefined {
  const digits = /^\+?(\d[\d,]*)(?:\.0+)?$/.exec(cell)?.[1].replace(/,/g, '');
  return digits !== undefined && digits.length >= 8 ? `…${digits.slice(-4)}` : undefined;
}

/** Numbers are shown as they are understood, so that a misread one is noticed. */
function previewCell(field: ColumnField | undefined, cell: string, market: Market, hide: boolean, untitled: boolean): Cell {
  if (cell === '') return NOTHING;
  const n = parseAmount(cell);
  // Whatever the column was chosen for: the wrong one can be chosen, and then it is an amount all the same.
  if (hide && n !== undefined) return HIDDEN;
  // Without titles nothing says what a column is, and a long number is more likely to identify somebody than to be a figure.
  const long = untitled ? longNumber(cell) : undefined;
  if (long) return { text: long };
  if (field === undefined) return anyCell(cell, hide, n);
  if (field === 'account') return { text: accountLabel(cell) ?? '' };
  if (!isNumber(field)) return { text: isExpected(field, cell) ? cell : masked(cell, hide) };
  const currency = nativeCurrency(market);
  if (n === undefined) return { text: `${masked(cell, hide)} (not a number)`, tone: 'loss' };
  return { text: field === 'quantity' ? formatQuantity(n, currency) : field === 'price' ? formatPrice(n, currency) : formatMoney(n, currency) };
}

/** A cell of a column that has not been chosen, which can hold anything: an amount, or an account number. */
function anyCell(cell: string, hide: boolean, n: number | undefined): Cell {
  if (n !== undefined && !/^\d{5,}$/.test(cell)) return { text: cell };
  return { text: isExpected('date', cell) || parseIsin(cell) ? cell : masked(cell, hide) };
}

/** What the column is there for, which is not masked although it has long runs of digits: an ISIN, BSE's six digit number. */
function isExpected(field: ColumnField, cell: string): boolean {
  if (field === 'date') return (parseDay(cell) ?? parseDay(cell, { dayFirst: true })) !== undefined;
  return parseIsin(cell) !== undefined || (field === 'symbol' && /^\d{6}$/.test(cell));
}

// ---- the review ----

const REASONS: Record<SkipReason, string> = {
  cash: 'Cash is not tracked.',
  option: 'Options cannot be tracked.',
  bond: 'Bonds cannot be tracked.',
  fund: 'There are no prices for this kind of fund.',
  short: 'Short positions cannot be tracked.',
  'no-price': 'The file has no purchase price for it.',
  transferred: 'It was transferred in, so the file does not say what you paid.',
  'incomplete-history': 'The file does not have all of its trades.',
  'other-market': 'Its market or currency is not supported.',
  unreadable: 'This row could not be read.',
};

/** The same reasons for a sentence about the whole file, which has no row next to it. */
const SHORT_REASONS: Record<SkipReason, string> = {
  cash: 'the row is cash.',
  option: 'the row is an option.',
  bond: 'the row is a bond.',
  fund: 'no prices for this kind of fund.',
  short: 'the row is a short position.',
  'no-price': 'no purchase price.',
  transferred: 'transferred in, with no price paid.',
  'incomplete-history': 'not all of the trades are in the file.',
  'other-market': 'market or currency not supported.',
  unreadable: 'the row could not be read.',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2024-07-12' -> '12 Jul 2024' */
function dayText(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function reviewModel(r: ReviewState, hide: boolean): ImportReviewModel {
  const plan = importPlan(r);
  const shown = r.rows.flatMap((row, i) => (row.item ? [{ row, i }] : []));
  const withAccount = new Set(shown.map(({ row }) => row.item!.source?.account)).size > 1;
  const labels = ['Symbol', 'Market', ...(withAccount ? ['Account'] : []), ...(hide ? [] : ['Qty', 'Buy price', 'Cost']), 'Buy date'];
  const renamed = shown.filter(({ row }) => row.found.nameDiffers).length;
  const unchecked = r.rows.filter((row) => row.found.retry).length;
  const attention: string[] = [];
  if (renamed > 0) attention.push(renamed === 1 ? 'One holding has another name on Yahoo Finance. Check that it is the right one.' : `${renamed} holdings have another name on Yahoo Finance. Check that they are the right ones.`);
  if (unchecked > 0) attention.push(`${countOf(unchecked, 'holding')} could not be checked right now.`);
  return {
    notes: r.notes,
    attention,
    checkAgain: unchecked > 0,
    columns: labels.map((label) => ({ label, align: ['Qty', 'Buy price', 'Cost'].includes(label) ? 'right' : 'left' })),
    rows: shown.map(({ row, i }) => rowModel(row, i, withAccount, hide)),
    leftOut: [...r.rows.filter((row) => !row.item).map(leftOutRow), ...r.skipped.map((row: SkippedRow) => ({ label: leftOutLabel(row.label), account: row.account, reason: REASONS[row.reason] }))],
    modes: modeChoices(r, plan.items),
    mode: plan.mode,
    notice: r.notice,
    selected: plan.items.length === 0 ? 'Tick at least one holding to import.' : `${plan.items.length} of ${shown.length} selected.`,
    button: buttonText(plan),
    canImport: plan.items.length > 0,
    saving: r.saving,
  };
}

function rowModel({ parsed, found, item, ticked }: ReviewRow, row: number, withAccount: boolean, hide: boolean): ImportRowModel {
  const { symbol, market, quantity, buyPrice, buyDate, source } = item!;
  const currency = nativeCurrency(market);
  // Some files repeat the symbol where the name should be.
  const name = parsed.name && !sameText(parsed.name, parsed.symbol) && !sameText(parsed.name, symbol) ? parsed.name : undefined;
  const hints: string[] = [];
  if (found.problem) hints.push(found.problem);
  if (found.nameDiffers) hints.push(`Yahoo Finance calls this ${found.foundName?.replace(/\.$/, '')}. Check that it is the same.`);
  if (found.priceDay) hints.push(`The last price is from ${dayText(found.priceDay)}.`);
  if (parsed.buyDate && !buyDate) hints.push('Its buy date is not possible, so it is imported without one.');
  return {
    row,
    label: symbolKey({ symbol, market }) + (withAccount && source?.account ? ` (${source.account})` : ''),
    ticked,
    name,
    yahoo: yahooName(found, name),
    cells: [
      { text: symbol },
      { text: market, tone: 'muted' },
      ...(withAccount ? [source?.account ? { text: source.account } : NOTHING] : []),
      ...(hide ? [] : [{ text: formatQuantity(quantity, currency) }, { text: formatPrice(buyPrice, currency) }, { text: formatMoney(quantity * buyPrice, currency) }]),
      buyDate ? { text: buyDate } : NOTHING,
    ],
    hints,
  };
}

const sameText = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether two names belong together is hard to tell for a program, so both are shown. A clear difference is a hint of its own. */
function yahooName({ foundName, nameDiffers, check }: ReviewRow['found'], name: string | undefined): string | undefined {
  if (nameDiffers) return undefined;
  if (foundName) return name && sameText(name, foundName) ? undefined : `Yahoo Finance: ${foundName}`;
  return name && check === 'found' ? 'Yahoo Finance gave no name to compare.' : undefined;
}

/** A symbol column can hold anything, such as a tax number. */
const leftOutLabel = (text: string): string => (parseIsin(text) ? text : safeText(text)) || 'Row without a name';

function leftOutRow({ parsed, found }: ReviewRow): { label: string; account?: string; reason: string } {
  return { label: leftOutLabel(parsed.symbol || parsed.isin || parsed.name || ''), account: parsed.account, reason: found.check === 'missing' && found.problem ? found.problem : 'Its symbol, quantity or price is not possible.' };
}

/** How many names a sentence lists before it only counts. */
const MAX_NAMES = 5;

/** "KO, T and VZ", "KO (2 holdings), T and 4 more". `names` has one entry per holding; `held` as in goneNote. */
function nameList(names: readonly string[], held: ReadonlyMap<string, number> = new Map()): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const shown = [...counts].slice(0, MAX_NAMES);
  const rest = names.length - shown.reduce((sum, [, n]) => sum + n, 0);
  const words = shown.map(([name, n]) => {
    const of = held.get(name);
    if (of !== undefined) return `${name} (${n.toLocaleString('en-US')} of ${of.toLocaleString('en-US')})`;
    return n > 1 ? `${name} (${n.toLocaleString('en-US')} holdings)` : name;
  });
  if (rest > 0) return `${words.join(', ')} and ${rest.toLocaleString('en-US')} more`;
  return listOf(words);
}

const listOf = (words: readonly string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words.join(''));

/** How much of an account name without a number fits into a list of symbols. */
const SHORT_ACCOUNT = 24;

/** The last digits of the account's number, which its label starts with or has in its name, or else the start of the name. */
function shortAccount(label: string): string {
  const digits = /…\p{Nd}+/u.exec(label)?.[0];
  if (digits) return digits;
  const letters = Array.from(label);
  return letters.length > SHORT_ACCOUNT ? `${letters.slice(0, SHORT_ACCOUNT - 1).join('').trimEnd()}…` : label;
}

/** Whether the file says anywhere which account it is from. */
const namesAccount = ({ rows, skipped }: ReviewState): boolean => [...rows.map((row) => row.parsed.account), ...skipped.map((row) => row.account)].some(Boolean);

/**
 * What of this broker's earlier holdings no ticked row stands for, said under the mode that replaces them. Empty while
 * the ticked rows stand for all of them, and left out when there is nothing that could go.
 */
function goneNote(r: ReviewState, items: readonly NewHolding[]): string | undefined {
  const { held, rows, broker } = r;
  if (held.matched.length === 0) return undefined; // nothing can go that the account warning does not cover
  const gone = notAmong(held.matched, items);
  if (gone.length === 0) return '';
  const listed = (list: readonly NewHolding[]) => list.map((item) => ({ symbol: normalizeSymbol(item.symbol, item.market), market: item.market, account: item.source?.account }));
  const several = new Set([...held.matched, ...listed(rows.flatMap((row) => row.item ?? []))].map((holding) => holding.account)).size > 1;
  const ticked = listed(items);
  /** By symbol, where there is a row but not for each holding, and nothing says which one it is: how many are held. */
  const unsure = new Map<string, number>();
  const names = gone.map(({ symbol, market, account }) => {
    // A symbol alone is not enough when the rows to import have it too, for another market or account.
    const same = ticked.filter((item) => item.symbol === symbol);
    if (same.length === 0) return symbol;
    if (!same.some((item) => item.market === market)) return `${symbol} (${market})`;
    if (account && !same.some((item) => item.account === undefined)) return several ? `${symbol} in ${shortAccount(account)}` : symbol;
    // With holdings in other accounts, which are not looked at here, a total would be too small.
    if (held.elsewhere.length === 0) unsure.set(symbol, held.matched.filter((holding) => holding.symbol === symbol && holding.market === market).length);
    return symbol;
  });

  const count = (n: number) => n.toLocaleString('en-US');
  const unnamed = namesAccount(r) ? held.matched.filter((holding) => !holding.account).length : 0;
  const sayUnnamed = unnamed > 0 && gone.some((holding) => !holding.account);
  // How many of the broker's holdings the sentences before this one speak of, if they speak of any.
  const spokenOf = namesAccount(r) ? (sayUnnamed ? unnamed : undefined) : held.matched.filter((holding) => holding.account).length || undefined;
  const are = gone.length === 1 ? 'is' : 'are';
  let who = `${count(gone.length)} of them ${are}`;
  if (held.broker === 1) who = 'It is';
  // After other accounts, which are gone too, this is about more; and "them" would be the few just spoken of.
  else if (held.elsewhere.length > 0) who = `${count(gone.length)} more ${are}`;
  else if (spokenOf !== undefined && spokenOf < held.broker) who = `${count(gone.length)} of your ${count(held.broker)} ${broker} holdings ${are}`;
  let list = `${who} not among the rows you import and will be gone: ${nameList(names, unsure)}.`;
  // "4 of your 4" says it badly.
  if (who.includes(' of your ') && gone.length === held.broker) list = `None of your ${count(held.broker)} ${broker} holdings is among the rows you import. All will be gone: ${nameList(names, unsure)}.`;
  if (!sayUnnamed) return list;

  let had = `${count(unnamed)} of them ${unnamed === 1 ? 'was' : 'were'}`;
  if (held.broker === 1) had = 'It was';
  else if (held.elsewhere.length > 0) had = `${count(unnamed)} of your ${count(held.broker)} ${broker} holdings ${unnamed === 1 ? 'was' : 'were'}`;
  const noName = `${had} imported without an account name.`;
  return (held.elsewhere.length > 0 ? [list, noName] : [noName, list]).join(' ');
}

/** What was typed by hand and is in the ticked rows too, said under a mode that keeps it. Empty and left out as above. */
function twiceNote({ held, rows }: ReviewState, items: readonly NewHolding[]): string | undefined {
  if (alsoByHand(held.hand, rows.flatMap((row) => row.item ?? [])).length === 0) return undefined;
  const symbols = alsoByHand(held.hand, items);
  return symbols.length === 0 ? '' : `You already have ${nameList(symbols)}, added by hand. ${symbols.length === 1 ? 'It' : 'They'} will be there twice.`;
}

function modeChoices(r: ReviewState, items: readonly NewHolding[]): ModeChoice[] {
  const { held, broker } = r;
  if (held.all === 0) return [];
  const { all, byHand } = held;
  const hand = byHand === 0 ? '' : byHand === all ? ', which I added by hand' : byHand === 1 ? ', including the one I added by hand' : `, including the ${byHand} I added by hand`;
  // Its label counts everything, so no list or account has to say what goes.
  const everything: ModeChoice = {
    value: 'replace-all',
    label: `Delete ${all === 1 ? 'my 1 holding' : `all ${countOf(all, 'holding')}`}${hand}`,
    hints: ['Everything you have now is deleted. Afterwards you have only the rows you import.'],
  };
  const twice = twiceNote(r, items);
  if (held.broker === 0) return [{ value: 'add', label: 'Add to my holdings', hints: [], twice }, everything];
  const old = `${held.broker.toLocaleString('en-US')} ${broker} holding${held.broker === 1 ? '' : 's'}`;
  return [
    {
      value: 'replace-broker',
      label: `Replace my ${old} from earlier imports`,
      hints: [`Changes you made to ${held.broker === 1 ? 'it' : 'them'} by hand are lost.`],
      gone: goneNote(r, items),
      warning: accountWarning(r),
      twice,
    },
    everything,
    { value: 'add', label: KEEP, hints: [`Your ${old} ${held.broker === 1 ? 'stays' : 'stay'}. What is also in this file will be there twice.`], twice },
  ];
}

const KEEP = 'Keep everything and add these';

/**
 * A file of one account must not quietly remove the holdings of the others, which are among those that "replace" counts.
 * Which account is which is not always certain, so the sentence does not claim that the file lacks it. A file that names
 * no account, such as Zerodha's Kite CSV, may well be of the same one, so then nothing is said to be gone. Keeping
 * everything is only advised where that cannot add what is in this file a second time.
 */
function accountWarning(r: ReviewState): string | undefined {
  const { elsewhere, matched, broker } = r.held;
  const named = namesAccount(r);
  let accounts = elsewhere;
  if (!named) {
    const counts = new Map<string, number>();
    for (const { account } of matched) if (account) counts.set(account, (counts.get(account) ?? 0) + 1);
    accounts = [...counts].map(([account, count]) => ({ account, count }));
  }
  if (accounts.length === 0) return undefined;

  const n = accounts.reduce((sum, { count }) => sum + count, 0);
  const one = accounts.length === 1;
  const subject = broker === 1 ? 'It is' : `${n.toLocaleString('en-US')} of them ${n === 1 ? 'is' : 'are'}`;
  const list = listOf(accounts.map(({ account, count }) => `${count.toLocaleString('en-US')} in ${account}`));
  const now = `choose "${KEEP}".`;

  if (named) {
    const where = one ? `${subject} in ${accounts[0].account} and will be gone.` : `${n.toLocaleString('en-US')} of them are in other accounts and will be gone: ${list}.`;
    const it = n === 1 ? 'it' : 'them';
    const later = `import ${one ? "that account's file" : "those accounts' files"} afterwards and ${now}`;
    const advice = matched.length === 0 ? `To keep ${it}, ${now}` : `If you still need ${it}, ${later}`;
    return `${where} This file does not seem to have ${one ? 'that account' : 'those accounts'}. ${advice}`;
  }
  const unsaid = 'does not say which account it is from';
  if (!one) return `${n.toLocaleString('en-US')} of them are in different accounts: ${list}. This file ${unsaid}, and replacing removes all of them.`;
  // Holdings without an account name may well be this file's own. "That account" could be read as the file's.
  const advice = matched.some((holding) => !holding.account) ? `import the file of ${accounts[0].account} afterwards and ${now}` : now;
  return `${subject} in ${accounts[0].account}, and this file ${unsaid}. If it is another one, ${advice}`;
}

function buttonText({ mode, items, removes }: ImportPlan): string {
  const n = items.length.toLocaleString('en-US');
  if (items.length === 0) return 'Import';
  if (removes === 0) return `Import ${countOf(items.length, 'holding')}`;
  if (mode === 'replace-broker') return `Import ${n} and replace ${removes.toLocaleString('en-US')}`;
  return `Import ${n} and delete ${removes === 1 ? '1' : `all ${removes.toLocaleString('en-US')}`}`;
}
