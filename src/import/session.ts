import { isDeepStrictEqual } from 'util';
import type { PanelView } from '../panel/views';
import { HoldingsStore, isFrom, isImportable, ImportOutcome, MAX_BROKER_LENGTH, NewHolding, storedAccount } from '../portfolio/store';
import { normalizeSymbol } from '../symbols';
import { Holding, Market } from '../types';
import { validateBuyDate } from '../validation';
import { safeName, sameAccount } from './accounts';
import { HEADER_ROWS } from './brokers/table';
import { guessColumns } from './columns';
import { applyColumns, interpretSheets } from './interpret';
import { ImportFileError, MAX_IMPORT_BYTES, readImportFile } from './readFile';
import { ResolvedHolding, ResolveDeps, resolveHoldings } from './resolve';
import { ColumnMapping, ImportMode, ParsedFile, ParsedHolding, Sheet, SkippedRow, SkipReason } from './types';

/**
 * One import, from choosing the file to the saved holdings. Every decision and all state are here: the webview only
 * draws what buildImportModel() makes of it, so it can be reloaded at any time. Knows nothing about VS Code.
 */

export type FileType = 'CSV' | 'Excel';

export interface PickedFile {
  name: string;
  size: number;
  read(): Promise<Uint8Array>;
}

/** The dialogs of the editor. */
export interface ImportDialogs {
  /** Undefined when the user cancels. */
  pickFile(): Promise<PickedFile | undefined>;
  /** A question the user has to answer first; true when `button` was clicked. */
  confirm(text: string, detail: string, button: string): Promise<boolean>;
  /** A message; true once `button` is clicked, false when it goes away. */
  notify(text: string, button?: string): Promise<boolean>;
}

export interface ImportDeps {
  store: Pick<HoldingsStore, 'list' | 'applyImport' | 'undoImport'>;
  lookups: ResolveDeps;
  dialogs: ImportDialogs;
}

export interface ImportHost {
  /** Something on the screen is different now. */
  onChange(): void;
  /** The import is over: saved, or given up. `view` is where to go; undefined = back to where the user was. */
  onEnd(view?: PanelView): void;
}

/** The columns the user can choose, in the order of the form. */
export const COLUMN_FIELDS = ['symbol', 'isin', 'quantity', 'price', 'totalCost', 'date', 'account'] as const;
export type ColumnField = (typeof COLUMN_FIELDS)[number];

/** What the user can do, as the webview sends it. */
export type ImportAction =
  | { action: 'choose' | 'cancel' | 'keep' | 'discard' | 'continue' | 'checkAgain' }
  /** `rev` of the screen the user saw: an import never does anything else than what its button said. */
  | { action: 'import'; rev: number }
  | { action: 'row'; row: number; on: boolean }
  | { action: 'allRows'; on: boolean }
  | { action: 'mode'; mode: ImportMode }
  | { action: 'column'; field: ColumnField; column?: number }
  | { action: 'sheet'; sheet: number }
  /** -1: there are no titles. */
  | { action: 'headerRow'; row: number }
  | { action: 'market'; market: Market }
  | { action: 'broker'; text: string };

export interface StartState {
  step: 'start';
  error?: string;
}

export interface ColumnsState {
  step: 'columns';
  sheets: Sheet[];
  fileType: FileType;
  /** An empty broker is one the user still has to name. */
  mapping: ColumnMapping;
  /** The titles are only a guess or missing, so the user can say which row they are in. */
  askHeaderRow: boolean;
  error?: string;
  /** Why most rows were left out, when that is all there is to say about an `error`. */
  reason?: SkipReason;
}

export interface ReviewRow {
  parsed: ParsedHolding;
  found: ResolvedHolding;
  /** What is saved when it is ticked. Undefined for a row that cannot be imported. */
  item?: NewHolding;
  ticked: boolean;
}

/** A holding, as far as it takes to tell what an import does to it. */
export interface Listed {
  symbol: string;
  market: Market;
  account?: string;
}

/** The holdings that are already there. */
export interface Held {
  all: number;
  byHand: number;
  /** From earlier imports of this broker. */
  broker: number;
  /** Those of `broker` that are in accounts the file does not seem to have. Empty when the file names no account. */
  elsewhere: Array<{ account: string; count: number }>;
  /**
   * The other holdings of `broker`, which the rows can be held against. Each has the label the file has for its account,
   * or its own when the file names none.
   */
  matched: Listed[];
  /** Those typed by hand. */
  hand: Listed[];
}

export interface ReviewState {
  step: 'review';
  broker: string;
  fileType: FileType;
  rows: ReviewRow[];
  skipped: SkippedRow[];
  notes: string[];
  mode: ImportMode;
  held: Held;
  /** From the click on Import until it is saved or has failed. */
  saving: boolean;
  notice?: string;
  error?: string;
}

export type StepState = StartState | { step: 'unsupported'; message: string } | ColumnsState | { step: 'checking'; done: number; total: number } | ReviewState;
export type ImportStep = StepState['step'];

const TEXT = {
  unreadable: 'This file could not be read. Check that it is a CSV or Excel file and try again.',
  tooLarge: 'This file is larger than 10 MB. Export only your holdings and try again.',
  noRows: 'With these columns, no row can be read as a holding. Check your choices.',
  checkFailed: 'The symbols could not be checked. Try again.',
  saveFailed: 'Your holdings could not be saved. Try again.',
  changed: 'Your holdings have changed in the meantime. Check the numbers again before you import.',
  undone: 'The import was undone.',
  undoRefused: 'Your holdings have changed since the import, so it cannot be undone.',
  undoFailed: 'The import could not be undone. Try again.',
};

/** "1 holding", "1,200 holdings" */
export function countOf(n: number, noun: string): string {
  return `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;
}

export interface ImportPlan {
  mode: ImportMode;
  items: NewHolding[];
  /** How many holdings are deleted. */
  removes: number;
}

/** What Import would do now. The screen, the question before deleting and the import itself all go by this. */
export function importPlan(r: ReviewState): ImportPlan {
  const mode = r.held.all === 0 || (r.held.broker === 0 && r.mode === 'replace-broker') ? 'add' : r.mode;
  return {
    mode,
    items: r.rows.flatMap((row) => (row.item && row.ticked ? [row.item] : [])),
    removes: mode === 'replace-all' ? r.held.all : mode === 'replace-broker' ? r.held.broker : 0,
  };
}

const stockKey = ({ symbol, market, account }: Listed): string => JSON.stringify([normalizeSymbol(symbol, market), market, storedAccount(account) ?? '']);

/**
 * The old holdings that no new one stands for, each new one for one at most. It stands for one with the same symbol,
 * market and account. An account that is missing on either side cannot be compared, so the stock alone then decides,
 * for what is left over.
 */
export function notAmong(old: readonly Listed[], items: readonly NewHolding[]): Listed[] {
  // By stock, the accounts of the rows that no holding has taken yet, in the order of the file.
  const free = new Map<string, Array<{ account?: string; stored?: string }>>();
  for (const { symbol, market, source } of items) {
    const stock = stockKey({ symbol, market });
    let rows = free.get(stock);
    if (!rows) free.set(stock, (rows = []));
    rows.push({ account: source?.account, stored: storedAccount(source?.account) });
  }
  const holdings = old.map((holding) => ({ holding, stock: stockKey({ ...holding, account: undefined }), stored: storedAccount(holding.account) }));
  const stoodFor = new Set<Listed>();
  const take = (some: typeof holdings, fits: (row: { account?: string; stored?: string }, stored?: string) => boolean) => {
    for (const { holding, stock, stored } of some) {
      if (stoodFor.has(holding)) continue;
      const rows = free.get(stock);
      const i = rows ? rows.findIndex((row) => fits(row, stored)) : -1;
      if (i < 0) continue;
      rows!.splice(i, 1);
      stoodFor.add(holding);
    }
  };
  const named = holdings.filter(({ holding }) => holding.account !== undefined);
  take(named, (row, stored) => row.stored === stored);
  take(named, (row) => row.account === undefined);
  // Last, because a holding without an account can have any row.
  take(holdings.filter(({ holding }) => holding.account === undefined), () => true);
  return old.filter((holding) => !stoodFor.has(holding));
}

/** The symbols of the new holdings that were also typed by hand, each once. */
export function alsoByHand(hand: readonly Listed[], items: readonly NewHolding[]): string[] {
  const typed = new Set(hand.map((holding) => stockKey({ ...holding, account: undefined })));
  return [...new Set(items.filter((item) => typed.has(stockKey({ symbol: item.symbol, market: item.market }))).map((item) => normalizeSymbol(item.symbol, item.market)))];
}

/** The first rows of the table, with the titles if it has them (`headerRow` is -1 when it does not). They say which columns there are. */
export function firstRows({ sheets, mapping }: ColumnsState): string[][] {
  const start = Math.max(0, mapping.headerRow);
  return sheets[mapping.sheet].rows.slice(start, start + 20);
}

/** The number of columns that can be chosen. */
export function columnCount(s: ColumnsState): number {
  return Math.min(200, Math.max(0, ...firstRows(s).map((row) => row.length)));
}

/** What is still missing before the columns can be used. */
export function columnsProblem({ mapping: m }: ColumnsState): string | undefined {
  if (m.symbol === undefined && m.isin === undefined) return 'Choose the column with the symbol or the ISIN.';
  if (m.quantity === undefined) return 'Choose the column with the quantity.';
  if (m.price === undefined && m.totalCost === undefined) return 'Choose the column with the purchase price or the total cost.';
  const used = COLUMN_FIELDS.flatMap((field) => m[field] ?? []);
  if (new Set(used).size < used.length) return 'The same column is chosen twice.';
  // Judged as it will be stored: an e-mail address is dropped, and nothing would be left but "Other". Two brokers that are
  // both called that would replace each other's holdings.
  const broker = safeName(m.broker, MAX_BROKER_LENGTH);
  if (!/[\p{L}\p{N}]/u.test(broker) || /^other$/i.test(broker)) return 'Enter the name of your broker.';
  return undefined;
}

export class ImportSession {
  state: StepState = { step: 'start' };
  /** Goes up with every change. */
  rev = 0;
  /** Goes up when the user gets to another screen, and `layout` when the same one gets other controls. */
  visit = 1;
  layout = 0;
  /** The chosen file is being read. */
  reading = false;
  /** The user wants to leave and has not said yet whether the import can be given up. */
  leaving?: { view?: PanelView };

  private ended = false;
  private picking = false;
  /** The check in progress. An answer that belongs to another one is late and ignored. */
  private checking?: { abort: AbortController; back: StartState | ColumnsState | ReviewState };

  constructor(
    private readonly deps: ImportDeps,
    private readonly host: ImportHost,
  ) {}

  act(a: ImportAction): void {
    if (this.ended) return;
    switch (a.action) {
      case 'choose':
        return void this.choose();
      case 'cancel':
        return this.checking ? this.stopChecking() : this.leave();
      case 'keep':
        this.leaving = undefined;
        return this.changed();
      case 'discard':
        return this.leaving && !this.saving ? this.end(this.leaving.view) : undefined;
      case 'import':
        return this.run(this.import(a.rev));
      default:
        if (this.state.step === 'columns') this.actOnColumns(this.state, a);
        else if (this.state.step === 'review' && !this.state.saving) this.actOnReview(this.state, a);
    }
  }

  /** Leaves the import for `view`, or for where the user was. Asks first when that would lose something. */
  leave(view?: PanelView): void {
    if (this.ended || this.saving) return;
    const s = this.checking?.back ?? this.state;
    if (s.step === 'columns' || (s.step === 'review' && s.rows.some((row) => row.item))) {
      this.leaving = { view };
      this.changed();
    } else this.end(view);
  }

  /** To be called whenever the stored holdings may be different: the review says how many of them go. */
  holdingsChanged(): void {
    const r = this.state;
    if (!this.ended && r.step === 'review' && !r.saving && this.updateHeld(r)) this.changed();
  }

  /** The panel is closed. Nothing more is looked up, shown or saved. */
  dispose(): void {
    this.ended = true;
    this.checking?.abort.abort();
    this.checking = undefined;
    this.state = { step: 'start' };
  }

  private get saving(): boolean {
    return this.state.step === 'review' && this.state.saving;
  }

  /** A mistake of ours in something that nobody waits for must not become an unhandled rejection. */
  private run(work: Promise<unknown>): void {
    void work.catch(() => undefined);
  }

  private changed(): void {
    this.rev++;
    this.host.onChange();
  }

  private go(state: StepState): void {
    if (state.step === 'review') this.updateHeld(state);
    this.state = state;
    this.reading = false;
    this.visit++;
    this.changed();
  }

  private end(view?: PanelView): void {
    if (this.ended) return;
    this.dispose();
    try {
      this.host.onEnd(view);
    } catch {
      // The import is over all the same, and what comes after, such as the offer to undo it, still has to happen.
    }
  }

  // ---- the file ----

  private async choose(): Promise<void> {
    const s = this.state;
    const canChoose = s.step === 'start' || s.step === 'unsupported' || (s.step === 'review' && !s.rows.some((row) => row.item));
    if (this.picking || !canChoose) return;
    this.picking = true;
    try {
      const file = await this.deps.dialogs.pickFile();
      // The step can only be another one when "Check again" was clicked meanwhile.
      if (this.ended || !file || this.state !== s) return;
      if (file.size > MAX_IMPORT_BYTES) throw new ImportFileError(TEXT.tooLarge);
      this.reading = true;
      this.changed();
      const bytes = await file.read();
      if (this.ended || this.state !== s) return;
      this.open(file.name, bytes);
    } catch (e) {
      if (!this.ended && this.state === s) this.go({ step: 'start', error: e instanceof ImportFileError ? e.message : TEXT.unreadable });
    } finally {
      this.picking = false;
    }
  }

  private open(name: string, bytes: Uint8Array): void {
    const sheets = readImportFile(name, bytes);
    // The start of a zip file, which every .xlsx is. The third byte cannot be in a text.
    const fileType: FileType = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 ? 'Excel' : 'CSV';
    const r = interpretSheets(sheets, name);
    if (r.kind === 'empty') this.go({ step: 'start', error: r.message });
    else if (r.kind === 'unsupported') this.go({ step: 'unsupported', message: r.message });
    else if (r.kind === 'parsed') this.run(this.checkFile(r.file, fileType, { step: 'start' }));
    else {
      const { guess } = r;
      const mapping = { ...guess, broker: guess.broker === 'Other' ? '' : guess.broker };
      this.go({ step: 'columns', sheets, fileType, mapping, askHeaderRow: isLost(guess) });
    }
  }

  // ---- matching columns ----

  private actOnColumns(s: ColumnsState, a: ImportAction): void {
    const m = s.mapping;
    const { sheet, headerRow, market, broker } = m;
    if (a.action === 'continue') return this.applyColumns(s);
    if (a.action === 'column') {
      if (a.column !== undefined && a.column >= columnCount(s)) return;
      s.mapping = { ...m, [a.field]: a.column };
    } else if (a.action === 'sheet') {
      if (!s.sheets[a.sheet] || a.sheet === sheet) return;
      s.mapping = { ...guessColumns([s.sheets[a.sheet]]), sheet: a.sheet, broker };
      s.askHeaderRow = isLost(s.mapping);
      this.layout++;
    } else if (a.action === 'headerRow') {
      if (a.row >= Math.min(HEADER_ROWS, s.sheets[sheet].rows.length) || a.row === headerRow) return;
      s.mapping = { sheet, headerRow: a.row, market, broker };
      this.layout++;
    } else if (a.action === 'market') s.mapping = { ...m, market: a.market };
    else if (a.action === 'broker') s.mapping = { ...m, broker: a.text.replace(/\s+/g, ' ').slice(0, MAX_BROKER_LENGTH) };
    else return;
    s.error = s.reason = undefined;
    this.changed();
  }

  private applyColumns(s: ColumnsState): void {
    if (columnsProblem(s)) return;
    s.reason = undefined;
    try {
      const file = applyColumns(s.sheets, { ...s.mapping, broker: s.mapping.broker.trim() });
      if (file.holdings.length === 0) return this.noRows(s, file);
      this.run(this.checkFile(file, s.fileType, s));
    } catch (e) {
      s.error = e instanceof ImportFileError ? e.message : TEXT.unreadable;
      this.changed();
    }
  }

  /** What the parser has to say, such as that the prices are in another currency, says more than the general sentence. */
  private noRows(s: ColumnsState, { notes, skipped }: ParsedFile): void {
    const own = notes.filter((note) => !/ left out and are not listed/.test(note));
    s.error = own.length > 0 ? own.join(' ') : TEXT.noRows;
    if (own.length === 0) s.reason = mostCommon(skipped.map((row) => row.reason));
    this.changed();
  }

  // ---- checking the symbols ----

  private async checkFile(file: ParsedFile, fileType: FileType, back: StartState | ColumnsState): Promise<void> {
    const { broker, holdings, skipped, notes } = file;
    const review = (found: ResolvedHolding[]): ReviewState => {
      const rows = holdings.map((parsed, i) => reviewRow(parsed, found[i], broker));
      return { step: 'review', broker, fileType, rows, skipped, notes, mode: 'replace-broker', held: heldNow(this.deps.store.list(), broker, rows, skipped), saving: false };
    };
    if (holdings.length === 0) this.show(() => review([]), back);
    else await this.check(holdings, back, review);
  }

  private async checkAgain(r: ReviewState): Promise<void> {
    const again = r.rows.flatMap((row, i) => (row.found.retry ? [i] : []));
    if (again.length === 0) return;

    await this.check(again.map((i) => r.rows[i].parsed), r, (found) => {
      again.forEach((i, n) => {
        const old = r.rows[i];
        r.rows[i] = reviewRow(old.parsed, found[n], r.broker, old.item ? old.ticked : true);
      });
      return r;
    });
  }

  private async check(holdings: ParsedHolding[], back: StartState | ColumnsState | ReviewState, next: (found: ResolvedHolding[]) => ReviewState): Promise<void> {
    const mine = (this.checking = { abort: new AbortController(), back });
    back.error = undefined;
    this.go({ step: 'checking', done: 0, total: holdings.length });
    const onProgress = (done: number, total: number): void => {
      if (this.checking !== mine) return;
      this.state = { step: 'checking', done, total };
      this.changed();
    };
    let found: ResolvedHolding[] | undefined;
    try {
      found = await resolveHoldings(holdings, this.deps.lookups, { onProgress, signal: mine.abort.signal });
    } catch {
      // Cancelled, which is dealt with where it happens, or a mistake of ours: the user can try again.
    }
    if (this.checking !== mine) return;
    this.checking = undefined;
    if (found) this.show(() => next(found), back);
    else this.fail(back);
  }

  /** Goes to the review, or back to the step before when it cannot be built or shown: never left on "Checking". */
  private show(review: () => ReviewState, back: StartState | ColumnsState | ReviewState): void {
    try {
      this.go(review());
    } catch {
      this.fail(back);
    }
  }

  private fail(back: StartState | ColumnsState | ReviewState): void {
    back.error = TEXT.checkFailed;
    // Not go(): for the review it reads the holdings again, which may be what failed.
    this.state = back;
    this.reading = false;
    this.visit++;
    this.changed();
  }

  private stopChecking(): void {
    const { abort, back } = this.checking!;
    this.checking = undefined;
    abort.abort();
    this.go(back);
  }

  // ---- the review ----

  private actOnReview(r: ReviewState, a: ImportAction): void {
    if (a.action === 'checkAgain') return this.run(this.checkAgain(r));
    if (a.action === 'row') {
      if (!r.rows[a.row]?.item) return;
      r.rows[a.row].ticked = a.on;
    } else if (a.action === 'allRows') for (const row of r.rows) row.ticked = a.on;
    else if (a.action === 'mode') {
      r.mode = a.mode;
      r.notice = undefined;
    } else return;
    this.changed();
  }

  /** Reads the stored holdings again. True when the numbers on the screen were out of date. */
  private updateHeld(r: ReviewState): boolean {
    const held = heldNow(this.deps.store.list(), r.broker, r.rows, r.skipped);
    if (isDeepStrictEqual(held, r.held)) return false;
    // What was shown as chosen stays chosen: "Add" must not turn into "Replace" because another window imported something.
    r.mode = importPlan(r).mode;
    r.held = held;
    r.notice = TEXT.changed;
    return true;
  }

  private async import(rev: number): Promise<void> {
    const r = this.state;
    if (r.step !== 'review' || r.saving || rev !== this.rev) return;
    if (this.updateHeld(r)) return this.changed();
    const plan = importPlan(r);
    if (plan.items.length === 0) return;
    r.saving = true;
    r.error = r.notice = undefined;
    this.changed();
    let outcome: ImportOutcome | undefined;
    try {
      const agreed = plan.mode !== 'replace-all' || (await this.confirmDeletion(r, plan));
      if (this.ended) return;
      // Holdings that came in while the question was open were not in its number.
      if (agreed && !this.updateHeld(r)) outcome = await this.deps.store.applyImport(plan.mode, r.broker, plan.items);
    } catch {
      r.error = TEXT.saveFailed;
    }
    r.saving = false;
    if (outcome) {
      this.end(plan.items.every((item) => item.market === 'CRYPTO') ? 'crypto' : 'stocks');
      await this.offerUndo(outcome, doneText(r.broker, plan.mode, outcome));
    } else if (!this.ended) {
      this.updateHeld(r);
      this.changed();
    }
  }

  private confirmDeletion(r: ReviewState, plan: ImportPlan): Promise<boolean> {
    const { byHand } = r.held;
    const old = plan.removes === 1 ? 'your 1 holding' : `all ${countOf(plan.removes, 'holding')}`;
    const some = byHand > 0 ? `This includes ${countOf(byHand, 'holding')} you added by hand.` : '';
    const detail = byHand === r.held.all ? `You added ${byHand === 1 ? 'it' : 'them'} by hand.` : some;
    return this.deps.dialogs.confirm(`Delete ${old} and import ${plan.items.length} from ${r.broker}?`, detail, 'Delete and import');
  }

  /** A message that cannot be shown is caught by run(), like any other failure after the import. */
  private async offerUndo(outcome: ImportOutcome, done: string): Promise<void> {
    const { dialogs, store } = this.deps;
    let text = done;
    while (await dialogs.notify(text, 'Undo')) {
      try {
        const undone = await store.undoImport(outcome);
        return void (await dialogs.notify(undone ? TEXT.undone : TEXT.undoRefused));
      } catch {
        text = TEXT.undoFailed;
      }
    }
  }
}

function doneText(broker: string, mode: ImportMode, { added, removed }: ImportOutcome): string {
  const old = removed === 0 ? '' : ` and ${mode === 'replace-all' ? 'deleted' : 'replaced'} ${removed.toLocaleString('en-US')}`;
  return `Imported ${countOf(added, 'holding')} from ${broker}${old}.`;
}

/** Fewer than two titles were recognised, so the row they were in is no more than a guess either. */
function isLost(guess: ColumnMapping): boolean {
  return guess.headerRow < 0 || COLUMN_FIELDS.filter((field) => guess[field] !== undefined).length < 2;
}

function mostCommon<T>(values: readonly T[]): T | undefined {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function reviewRow(parsed: ParsedHolding, found: ResolvedHolding, broker: string, ticked = true): ReviewRow {
  const { symbol, market, quantity, buyPrice, buyDate, account } = found;
  const item: NewHolding = { symbol, market, quantity, buyPrice, source: account ? { broker, account } : { broker } };
  // A holding is fine without its date, so a wrong one never costs the holding.
  if (buyDate && validateBuyDate(buyDate) === undefined) item.buyDate = buyDate;
  return { parsed, found, ticked, ...(found.check !== 'missing' && isImportable(item) ? { item } : {}) };
}

/**
 * Which account of the file stands for which stored one, one to one. An equal label is the same account. Otherwise it
 * takes a file or an earlier one that left the numbers out, and only when no other account on either side could be meant.
 */
function matchAccounts(stored: ReadonlyArray<string | undefined>, inFile: ReadonlyArray<string | undefined>): Map<string | undefined, string | undefined> {
  const standsFor = new Map(inFile.filter((account) => stored.includes(account)).map((account) => [account, account]));
  for (const account of inFile) {
    if (account === undefined || stored.includes(account)) continue;
    const [fit, ...more] = stored.filter((old) => sameAccount(account, old));
    if (fit !== undefined && more.length === 0 && inFile.filter((other) => sameAccount(other, fit)).length === 1) standsFor.set(fit, account);
  }
  return standsFor;
}

function heldNow(holdings: readonly Holding[], broker: string, rows: readonly ReviewRow[], skipped: readonly SkippedRow[]): Held {
  const inFile = [...new Set([...rows.map((row) => row.parsed.account), ...skipped.map((row) => row.account)].map((account) => storedAccount(account)))];
  const ofBroker = holdings.filter((h) => isFrom(h, broker));
  const standsFor = matchAccounts([...new Set(ofBroker.map((h) => h.source?.account))], inFile);
  const namesNone = inFile.every((account) => account === undefined);
  const matched: Listed[] = [];
  const elsewhere = new Map<string, number>();
  for (const { symbol, market, source } of ofBroker) {
    const account = source?.account;
    if (account === undefined || namesNone) matched.push({ symbol, market, account });
    else if (standsFor.has(account)) matched.push({ symbol, market, account: standsFor.get(account) });
    else elsewhere.set(account, (elsewhere.get(account) ?? 0) + 1);
  }
  const hand = holdings.filter((h) => !h.source).map(({ symbol, market }) => ({ symbol, market }));
  return {
    all: holdings.length,
    byHand: hand.length,
    broker: ofBroker.length,
    elsewhere: [...elsewhere].map(([account, count]) => ({ account, count })),
    matched,
    hand,
  };
}
