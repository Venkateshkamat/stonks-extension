import { randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'util';
import { Emitter, Event } from '../util/emitter';
import type { ImportMode } from '../import/types';
import { Holding, HoldingSource, MARKETS } from '../types';
import { normalizeSymbol, validateSymbol } from '../symbols';
import { isAmount, parseBuyDate, validateBuyDate } from '../validation';

/** Subset of vscode.Memento used for persistence. */
export interface KeyValueStore {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): PromiseLike<void>;
}

export const HOLDINGS_KEY = 'stonks.holdings';
export const MAX_BROKER_LENGTH = 40;
export const MAX_ACCOUNT_LENGTH = 60;
/** How long after a write this instance trusts its own list over what the storage hands back. */
const OWN_WRITE_MS = 500;
/** Characters that show nothing but reorder or split the text around them. The joiners U+200C and U+200D are not among them: Indian scripts and emoji need those. */
const INVISIBLE = /[\p{Bidi_Control}\u00ad\u200b\u2060\ufeff]/gu;

/** Whether a stored entry can be used. `source` is not looked at: list() leaves a malformed one out and keeps the holding. */
export function isValidHolding(h: unknown): h is Holding {
  if (!h || typeof h !== 'object') return false;
  const x = h as Record<string, unknown>;
  return (
    typeof x.id === 'string' &&
    typeof x.symbol === 'string' &&
    x.symbol.length > 0 &&
    typeof x.market === 'string' &&
    (MARKETS as readonly string[]).includes(x.market) &&
    typeof x.quantity === 'number' &&
    Number.isFinite(x.quantity) &&
    x.quantity > 0 &&
    typeof x.buyPrice === 'number' &&
    Number.isFinite(x.buyPrice) &&
    x.buyPrice > 0 &&
    (x.buyDate === undefined || typeof x.buyDate === 'string')
  );
}

export type NewHolding = Omit<Holding, 'id'>;

/** What applyImport() did, and what undoImport() needs to take it back. */
export interface ImportOutcome {
  /** Number of holdings added and removed. */
  added: number;
  removed: number;
  /** The whole list as it was before and after the import. */
  before: Holding[];
  after: Holding[];
}

/**
 * A broker or account name as it is stored: on one line, with single plain spaces, without control or invisible
 * characters, accents in one form (NFC), and cut to `max` without leaving half a character at the end.
 */
function tidy(text: string, max: number): string {
  const line = text.replace(INVISIBLE, '').normalize('NFC').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return line.slice(0, max).replace(/[\ud800-\udbff]$/, '').trim();
}

/** An account label as it is stored, so that the label a file has can be compared with it. */
export function storedAccount(label = ''): string | undefined {
  return tidy(label, MAX_ACCOUNT_LENGTH) || undefined;
}

/** Brokers are the same when only case and spacing differ. */
function brokerKey(broker: string): string {
  return tidy(broker, MAX_BROKER_LENGTH).toLowerCase();
}

/** Whether a holding was imported from `broker`: these are the ones that importing its file again replaces. */
export function isFrom(h: Holding, broker: string): boolean {
  return h.source !== undefined && brokerKey(h.source.broker) === brokerKey(broker);
}

/**
 * The source as stored. Without a usable broker there is none, and the holding counts as hand-typed; a malformed account
 * is left out, so that the next import of the broker still finds the holding.
 */
function readSource(raw: unknown): HoldingSource | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const label = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? tidy(v, max) : '');
  const broker = label((raw as Record<string, unknown>).broker, MAX_BROKER_LENGTH);
  const account = label((raw as Record<string, unknown>).account, MAX_ACCOUNT_LENGTH);
  if (!broker) return undefined;
  return account ? { broker, account } : { broker };
}

/** A copy without empty optional fields and without a malformed source. */
function clean(h: Holding): Holding {
  const { source: raw, ...holding } = h;
  if (!holding.buyDate) delete holding.buyDate;
  const source = readSource(raw);
  return source ? { ...holding, source } : holding;
}

/**
 * Whether an item could have been typed by hand: a well-formed symbol, and quantity, price and buy date within the limits
 * of validation.ts. applyImport() refuses everything else, so rows that fail this belong with the skipped ones. Ask once
 * the symbol is known: a row that only has an ISIN fails.
 */
export function isImportable(item: Pick<NewHolding, 'symbol' | 'market' | 'quantity' | 'buyPrice' | 'buyDate'>): boolean {
  return (
    MARKETS.includes(item.market) &&
    validateSymbol(item.symbol, item.market) === undefined &&
    isAmount(item.quantity) &&
    isAmount(item.buyPrice) &&
    validateBuyDate(item.buyDate ?? '') === undefined
  );
}

/**
 * The holding to store for an imported item. Fields are picked one by one, so nothing else a file says (a name, an ISIN)
 * can end up in the synced storage. The error names no value, because a badly read file can have anything in the
 * symbol's place.
 */
function importedHolding(item: NewHolding, broker: string, position: string): Holding {
  if (!isImportable(item)) throw new Error(`Nothing was imported: holding ${position} is not valid.`);
  const account = tidy(item.source?.account ?? '', MAX_ACCOUNT_LENGTH);
  const buyDate = parseBuyDate(item.buyDate ?? '');
  return {
    id: randomUUID(),
    symbol: normalizeSymbol(item.symbol, item.market),
    market: item.market,
    quantity: item.quantity,
    buyPrice: item.buyPrice,
    ...(buyDate ? { buyDate } : {}),
    source: account ? { broker, account } : { broker },
  };
}

/** Compares lists as they are stored, i.e. as JSON: key order and undefined fields make no difference. */
function sameList(a: readonly Holding[], b: readonly Holding[]): boolean {
  const stored = (list: readonly Holding[]): unknown => JSON.parse(JSON.stringify(list));
  return isDeepStrictEqual(stored(a), stored(b));
}

export class HoldingsStore {
  private readonly changed = new Emitter<void>();
  readonly onDidChange: Event<void> = this.changed.event;

  /**
   * What this instance wrote last, for a moment after the write. The extension host can hand back an echo of an earlier
   * write then (see PinStore), and an edit based on it would undo the last one. Not kept for longer, unlike the pins:
   * holdings added in another window or by Settings Sync must show up here, and must not be overwritten. `until` is on
   * the performance.now() clock, which does not jump when the computer's time is changed.
   */
  private own?: { list: Holding[]; until: number };

  constructor(private readonly storage: KeyValueStore) {}

  /** The usable stored holdings, as copies. Entries that are not valid are left out, and the next save drops them for good. */
  list(): Holding[] {
    const raw = this.own && performance.now() < this.own.until ? this.own.list : this.storage.get<unknown[]>(HOLDINGS_KEY, []);
    return Array.isArray(raw) ? raw.filter(isValidHolding).map(clean) : [];
  }

  get(id: string): Holding | undefined {
    return this.list().find((h) => h.id === id);
  }

  async add(input: NewHolding): Promise<Holding> {
    const holding = clean({ ...input, symbol: normalizeSymbol(input.symbol, input.market), id: randomUUID() });
    await this.save([...this.list(), holding]);
    return holding;
  }

  /** Updates quantity / buyPrice / buyDate (pass buyDate: undefined to clear). Symbol, market and source are fixed. */
  async update(id: string, patch: Partial<Pick<Holding, 'quantity' | 'buyPrice' | 'buyDate'>>): Promise<Holding | undefined> {
    const all = this.list();
    const idx = all.findIndex((h) => h.id === id);
    if (idx < 0) return undefined;
    const next: Holding = { ...all[idx], ...patch };
    if (!next.buyDate) delete next.buyDate;
    all[idx] = next;
    await this.save(all);
    return next;
  }

  async remove(id: string): Promise<boolean> {
    const all = this.list();
    const rest = all.filter((h) => h.id !== id);
    if (rest.length === all.length) return false;
    await this.save(rest);
    return true;
  }

  /** How many holdings each way of replacing would delete: those of `broker`, and all of them. */
  importCounts(broker: string): { broker: number; all: number } {
    const all = this.list();
    return { broker: all.filter((h) => isFrom(h, broker)).length, all: all.length };
  }

  /**
   * Adds the holdings of a broker file in one save, first removing what `mode` says: this broker's earlier holdings
   * ('replace-broker'; hand-typed ones and other brokers' stay), everything ('replace-all') or nothing ('add').
   * The new ones take the place of the first one removed, so importing a broker's file again does not move it down the
   * table; with nothing removed they go to the end. The others keep their id and order. The account of each item is
   * taken from its `source`, the broker from `broker`.
   *
   * All or nothing: throws before anything is written when an item is not valid, and when there are no items (an import
   * of nothing must never empty the portfolio).
   */
  async applyImport(mode: ImportMode, broker: string, items: readonly NewHolding[]): Promise<ImportOutcome> {
    const name = tidy(broker, MAX_BROKER_LENGTH);
    if (!name) throw new Error('Nothing was imported: the broker has no name.');
    if (items.length === 0) throw new Error('Nothing was imported: there are no holdings to import.');
    const added = items.map((item, i) => importedHolding(item, name, `${i + 1} of ${items.length}`));
    const before = this.list();
    const goes = (h: Holding) => mode === 'replace-all' || (mode === 'replace-broker' && isFrom(h, name));
    const firstRemoved = before.findIndex(goes);
    const after = before.filter((h) => !goes(h));
    const removed = before.length - after.length;
    after.splice(firstRemoved < 0 ? after.length : firstRemoved, 0, ...added);
    await this.save(after);
    return { added: added.length, removed, before, after };
  }

  /**
   * Puts back the list from before an import. Only while the list is still exactly what the import left: after any other
   * change it does nothing and returns false, so that change is not lost.
   */
  async undoImport(outcome: ImportOutcome): Promise<boolean> {
    if (!sameList(this.list(), outcome.after)) return false;
    await this.save(outcome.before);
    return true;
  }

  private async save(holdings: Holding[]): Promise<void> {
    const own = (this.own = { list: holdings, until: Infinity });
    try {
      await this.storage.update(HOLDINGS_KEY, holdings);
      own.until = performance.now() + OWN_WRITE_MS;
    } catch (e) {
      if (this.own === own) this.own = undefined;
      throw e;
    } finally {
      // After a failed write too: the storage may hold the new list all the same, and what is shown has to match it.
      this.changed.fire();
    }
  }
}
