/** Setup for the tests of the import screens: made-up broker files, lookups and dialogs that answer when the test says so. */
import { ResolveDeps } from '../src/import/resolve';
import { ImportAction, ImportDialogs, ImportSession, ImportStep, PickedFile, ReviewState } from '../src/import/session';
import { HttpError, NotFoundError } from '../src/market/http';
import { NamedQuote } from '../src/market/provider';
import { PanelView } from '../src/panel/views';
import { HOLDINGS_KEY, HoldingsStore } from '../src/portfolio/store';
import { nativeCurrency, symbolKey } from '../src/symbols';
import { Holding, Market, SymbolRef } from '../src/types';
import { MemStore } from './controllerSetup';
import { FIDELITY_HEADER } from './importSamples';
import { settle } from './visualsHelpers';

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(e: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export function picked(name: string, content: string | Uint8Array, size?: number): PickedFile & { reads: number } {
  const bytes = typeof content === 'string' ? Buffer.from(content) : content;
  const file = {
    name,
    size: size ?? bytes.length,
    reads: 0,
    read: async () => {
      file.reads++;
      return bytes;
    },
  };
  return file;
}

/** A row of an invented Fidelity file: account name, symbol, quantity, average cost, company name and account number. */
export type FidelityRow = [account: string, symbol: string, quantity: number, price: number, name?: string, number?: string];

export const fidelityFile = (rows: FidelityRow[], fileName = 'Portfolio_Positions.csv') =>
  picked(fileName, [FIDELITY_HEADER, ...rows.map(([account, symbol, q, price, name, number]) => `${number ?? 'X00012345'},${account},${symbol},${name ?? ''},${q},$1.00,,$1.00,,,,,,$${(q * price).toFixed(2)},$${price.toFixed(2)},Cash,`)].join('\n'));

/** A file that no broker format knows. */
export const unknownFile = (lines: string[], fileName = 'holdings.csv') => picked(fileName, lines.join('\n'));
export const PLAIN = ['Ticker,Units,Average price,Bought,Acct', 'AAPL,10,150.5,2024-03-05,Main', 'MSFT,3,300,,Main'];

export const held = (id: string, symbol: string, broker?: string, account?: string, market: Market = 'US'): Holding => ({
  id,
  symbol,
  market,
  quantity: 1,
  buyPrice: 10,
  ...(broker ? { source: account ? { broker, account } : { broker } } : {}),
});

/** Lookups that find every symbol, unless told otherwise; `asked` is everything that was passed to them. */
export class FakeLookups implements ResolveDeps {
  asked: string[] = [];
  /** By symbol: 'missing', 'offline', 'limited' or the name of the listing. */
  answers: Record<string, string> = {};
  /** While set, quotes wait for release(). */
  waiting?: Array<() => void>;
  offline = false;

  hold(): void {
    this.waiting = [];
  }

  async release(): Promise<void> {
    const waiting = this.waiting ?? [];
    this.waiting = undefined;
    waiting.forEach((go) => go());
    await settle();
  }

  quote = async (ref: SymbolRef): Promise<NamedQuote> => {
    this.asked.push(symbolKey(ref));
    if (this.waiting) await new Promise<void>((go) => this.waiting!.push(go));
    const answer = this.answers[ref.symbol];
    if (this.offline || answer === 'offline') throw new Error('offline');
    if (answer === 'limited') throw new HttpError(429, 'HTTP 429');
    if (answer === 'missing') throw new NotFoundError('no such symbol');
    return { symbol: ref.symbol, price: 100, prevClose: 99, change: 1, changePercent: 1, currency: nativeCurrency(ref.market), source: 'yahoo', time: Date.now(), name: answer };
  };

  findIsin = async (isin: string): Promise<SymbolRef | undefined> => {
    this.asked.push(isin);
    if (this.waiting) await new Promise<void>((go) => this.waiting!.push(go));
    if (this.offline) throw new Error('offline');
    return undefined;
  };
}

/** Dialogs that record what they are asked. A question or a message with a button stays open until the test answers it. */
export class FakeDialogs implements ImportDialogs {
  picks = 0;
  /** What the next file dialogs give; with none left, the dialog is cancelled. */
  files: Array<PickedFile | Promise<PickedFile | undefined>> = [];
  questions: Array<{ text: string; detail: string; button: string; answer: (yes: boolean) => void }> = [];
  messages: Array<{ text: string; button?: string; answer: (clicked: boolean) => void }> = [];

  pickFile = async (): Promise<PickedFile | undefined> => {
    this.picks++;
    return this.files.shift();
  };

  confirm = (text: string, detail: string, button: string): Promise<boolean> => new Promise((answer) => void this.questions.push({ text, detail, button, answer }));

  notify = (text: string, button?: string): Promise<boolean> => new Promise((answer) => void this.messages.push({ text, button, answer }));
}

export interface SessionHarness {
  session: ImportSession;
  memento: MemStore;
  store: HoldingsStore;
  lookups: FakeLookups;
  dialogs: FakeDialogs;
  /** The arguments of every applyImport. */
  applied: Array<Parameters<HoldingsStore['applyImport']>>;
  ends: Array<PanelView | undefined>;
  changes: number;
  step(): ImportStep;
  review(): ReviewState;
  act(a: ImportAction): Promise<void>;
  /** Chooses `file` and waits until it has been read and checked. */
  choose(file: PickedFile): Promise<void>;
  /** Clicks the Import button of the screen there is now. */
  clickImport(): Promise<void>;
  /** As a change in another window or by Settings Sync: written past this store. */
  elsewhere(holdings: Holding[]): void;
}

export function sessionHarness(holdings: Holding[] = []): SessionHarness {
  const memento = new MemStore();
  memento.data.set(HOLDINGS_KEY, holdings);
  const store = new HoldingsStore(memento);
  const lookups = new FakeLookups();
  const dialogs = new FakeDialogs();
  const applied: SessionHarness['applied'] = [];
  const apply = store.applyImport.bind(store);
  store.applyImport = (...args) => {
    applied.push(args);
    return apply(...args);
  };
  const ends: SessionHarness['ends'] = [];
  const h: SessionHarness = {
    session: undefined as unknown as ImportSession,
    memento,
    store,
    lookups,
    dialogs,
    applied,
    ends,
    changes: 0,
    step: () => h.session.state.step,
    review: () => {
      const s = h.session.state;
      if (s.step !== 'review') throw new Error(`not on the review but on ${s.step}`);
      return s;
    },
    async act(a) {
      h.session.act(a);
      await settle();
    },
    async choose(file) {
      dialogs.files.push(file);
      await h.act({ action: 'choose' });
    },
    clickImport: () => h.act({ action: 'import', rev: h.session.rev }),
    elsewhere: (list) => void memento.data.set(HOLDINGS_KEY, list),
  };
  h.session = new ImportSession({ store, lookups, dialogs }, { onChange: () => h.changes++, onEnd: (view) => ends.push(view) });
  return h;
}
