import { dateOfDay } from '../market/extended';
import { easternOffsetMs, istOffset, localOf, MS_DAY } from '../market/hours';
import { HttpError } from '../market/http';
import { NamedQuote } from '../market/provider';
import { saysMissing } from '../market/yahoo';
import { nativeCurrency, symbolKey } from '../symbols';
import { COINS, Market, SymbolRef } from '../types';
import { mapSettled } from '../util/async';
import { namesDiffer } from './names';
import { ParsedHolding } from './types';

/** `found`: has a price. `unchecked`: the lookup failed, but the symbol can be imported. `missing`: cannot be priced. */
export type SymbolCheck = 'found' | 'unchecked' | 'missing';

/** A holding with the symbol and market to store. For a missing one these stay as the file has them. */
export interface ResolvedHolding extends ParsedHolding {
  check: SymbolCheck;
  /** Shown to the user, for anything that was not found. */
  problem?: string;
  /** There was no answer, so checking the row again can help. Set on every unchecked row and on some missing ones. */
  retry?: true;
  /** What the data provider calls the listing that was found, when it says. For the review only. */
  foundName?: string;
  /** The file's name and `foundName` do not seem to belong together: the user should look at this row. */
  nameDiffers?: true;
  /** Only when the last price is old: its day (YYYY-MM-DD) in the market's time zone. The share may no longer be traded. */
  priceDay?: string;
}

export interface ResolveDeps {
  quote(ref: SymbolRef): Promise<NamedQuote>;
  /** The listing with this ISIN, or undefined when the provider does not know it. */
  findIsin(isin: string): Promise<SymbolRef | undefined>;
}

export interface ResolveOptions {
  /** Counts distinct symbols, not rows: the same stock in two accounts is checked once. Starts with (0, total). */
  onProgress?(done: number, total: number): void;
  signal?: AbortSignal;
  now?: () => number;
}

/** Symbols checked at once, the same as the quotes of a refresh. */
const CONCURRENCY = 4;
/** Stop asking after this many failures in a row: rate limited, or anything else (offline, each may take a 10s timeout). */
const MAX_RATE_LIMITED = 3;
const MAX_FAILURES = 8;
/** A price older than this is worth a hint. Markets are closed for about 10 days at most. */
const OLD_PRICE_MS = 14 * MS_DAY;

/**
 * NSE series that some brokers add to a symbol (TATASTEEL-BE): the same shares, traded under other rules. Rights (RE),
 * warrants (W1) and partly paid shares (E1) are left out on purpose: without the suffix they would get the price of the
 * ordinary share.
 */
const SERIES_SUFFIX = /-(EQ|BE|BZ|BL|BT|SM|ST|SZ|GB|IV|RR)$/;
/** BSE's number for a stock (500325). Yahoo only knows BSE stocks by their letters. */
const BSE_CODE = /^\d{6}$/;
const GOLD_BOND = /^SGB[A-Z]{3}\d{2}/;

const PROBLEMS = {
  unchecked: 'Could not be checked right now. You can still import it.',
  lookupFailed: 'The lookup failed. Try again in a few minutes.',
  noPrice: 'No price found for this symbol.',
  noIsin: 'No price found for this ISIN.',
  noFund: 'No price found for this ISIN. Mutual funds cannot be tracked, and an ETF needs its symbol.',
  bseCode: 'No price found for this BSE number.',
  goldBond: 'No prices are available for sovereign gold bonds.',
  currency: 'Its price is in a currency that does not fit this market.',
  unreadable: 'This is not a symbol that can be looked up.',
} as const;

const isIndian = (market: Market): boolean => nativeCurrency(market) === 'INR';

/**
 * What a ticker looks like. Everything else in a symbol column stays on this computer: names ("ROTH IRA"), account
 * numbers, CUSIPs, option codes.
 */
const TICKER: Record<Market, RegExp> = {
  US: /^[A-Z]{1,5}(\.[A-Z]{1,2})?$/,
  NSE: /^(?=.*[A-Z])(?!.*\d{5})[A-Z0-9][A-Z0-9&-]{0,14}$/,
  BSE: /^(?=.*[A-Z])(?!.*\d{5})[A-Z0-9][A-Z0-9&-]{0,14}$/,
  CRYPTO: /^(?=.*[A-Z])(?!.*\d{5})[A-Z0-9]{1,10}$/,
};

/** An Indian tax number (PAN, "ABCDE1234F") and a Zerodha client ID ("AB1234"), which can sit in a symbol column. */
const PAN = /[A-Z]{5}\d{4}[A-Z]/;
const CLIENT_ID = /^[A-Z]{2}\d{4}$/;

/**
 * Share classes that some brokers (Fidelity) write without a separator. None is a symbol of its own, so they are put
 * right without asking: left as they are after a failed lookup, they would never get a price. Others, like CMCSA, are.
 */
const JOINED_CLASS = /^((AKO|BF|BRK|CRD|MOG)[AB]|(HEI|PBR)A|(BIO|GEF|LEN|UHAL|WSO)B)$/;

/** The symbol in the form stored here, and the market it is on: the file's, unless the symbol itself names the exchange. */
function tidy(input: string, market: Market): SymbolRef {
  const s = input.trim().toUpperCase();
  if (isIndian(market)) {
    const exchange = /\.(NS|BO)$/.exec(s)?.[1];
    return exchange ? { symbol: s.slice(0, -3), market: exchange === 'BO' ? 'BSE' : 'NSE' } : { symbol: s, market };
  }
  if (market === 'CRYPTO') {
    // BTCUSD is BTC, but TUSD and CRVUSD are coins of their own: only a major coin is shortened.
    const base = /^([A-Z0-9]+?)[-/]?USD$/.exec(s)?.[1];
    const isPair = /[-/]USD$/.test(s) || COINS.some((c) => c.name === base);
    return { symbol: base && isPair ? base : s, market };
  }
  // BRK/B, BRK B, BRK-B and BRKB are all stored as BRK.B. After a space alone only one letter is a class: "JOHN LI" is a person.
  const joined = JOINED_CLASS.test(s);
  return { symbol: joined ? `${s.slice(0, -1)}.${s.slice(-1)}` : s.replace(/^([A-Z]+)(?:\s*[/-]\s*([A-Z]{1,2})|\s+([A-Z]))$/, '$1.$2$3'), market };
}

const withoutSeries = (ref: SymbolRef): SymbolRef => (isIndian(ref.market) ? { ...ref, symbol: ref.symbol.replace(SERIES_SUFFIX, '') } : ref);

/**
 * Whether a symbol holds a number that identifies a person. Separators do not hide it. The exchange and series are taken
 * off first: EBBETF0430-EQ would otherwise read as a tax number.
 */
function isPersonal({ symbol, market }: SymbolRef): boolean {
  const bare = symbol.replace(/\.(NS|BO)$/, '').replace(SERIES_SUFFIX, '').replace(/[^A-Z0-9]/g, '');
  // In the crypto column AB1234 and AB1234USD would both be asked for as a pair with USD.
  const id = market === 'CRYPTO' ? bare.replace(/USD$/, '') : bare;
  return PAN.test(bare) || (market !== 'US' && CLIENT_ID.test(id));
}

/** The listings a tidied symbol may stand for, in the order to try them; none when it cannot be a ticker. */
function candidates(ref: SymbolRef): SymbolRef[] {
  const { symbol, market } = ref;
  if (isPersonal(ref) || !TICKER[market].test(symbol)) return [];
  const refs = [ref];
  const plain = withoutSeries(ref);
  if (plain.symbol !== symbol) refs.push(plain);
  // The same letters can be another company on the other exchange, so a stock the file has on BSE is not looked for on NSE.
  if (market === 'NSE') refs.push({ symbol: plain.symbol, market: 'BSE' });
  if (market === 'US' && /^[A-Z]{2,4}[AB]$/.test(symbol)) refs.push({ symbol: `${symbol.slice(0, -1)}.${symbol.slice(-1)}`, market });
  return refs;
}

type QuoteAnswer = { found: true; name?: string; time: number } | 'missing' | 'currency' | 'failed';

interface Outcome {
  check: SymbolCheck;
  problem?: string;
  retry?: true;
  ref?: SymbolRef;
  name?: string;
  /** When the price is from, epoch milliseconds. */
  time?: number;
}

/** The lookups of one import: every symbol and ISIN is asked for once, and nothing more after an abort or too many failures. */
class Lookups {
  private readonly quotes = new Map<string, Promise<QuoteAnswer>>();
  private readonly isins = new Map<string, Promise<SymbolRef | 'none' | 'failed'>>();
  private rateLimited = 0;
  private failures = 0;

  constructor(
    private readonly deps: ResolveDeps,
    private readonly signal?: AbortSignal,
  ) {}

  quote(ref: SymbolRef): Promise<QuoteAnswer> {
    return once(this.quotes, symbolKey(ref), async () => {
      const r = await this.ask(() => this.deps.quote(ref));
      if (r === 'failed') return 'failed';
      if (r === 'missing') return 'missing';
      return r.value.currency === nativeCurrency(ref.market) ? { found: true, name: r.value.name, time: r.value.time } : 'currency';
    });
  }

  isin(isin: string): Promise<SymbolRef | 'none' | 'failed'> {
    return once(this.isins, isin, async () => {
      // A 404 here is from the search itself and says nothing about the ISIN: only an answer without a listing does.
      const r = await this.ask(() => this.deps.findIsin(isin), () => false);
      return typeof r === 'string' ? 'failed' : (r.value ?? 'none');
    });
  }

  private async ask<T>(load: () => Promise<T>, saysUnknown = saysMissing): Promise<{ value: T } | 'missing' | 'failed'> {
    if (this.signal?.aborted) throw abortError();
    if (this.rateLimited >= MAX_RATE_LIMITED || this.failures >= MAX_FAILURES) return 'failed';
    try {
      const value = await load();
      this.rateLimited = this.failures = 0;
      return { value };
    } catch (e) {
      if (saysUnknown(e)) {
        this.rateLimited = this.failures = 0;
        return 'missing';
      }
      this.failures++;
      if (e instanceof HttpError && e.status === 429) this.rateLimited++;
      return 'failed';
    }
  }
}

function once<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let p = cache.get(key);
  if (!p) cache.set(key, (p = load()));
  return p;
}

function abortError(): Error {
  const e = new Error('Checking the symbols was cancelled');
  e.name = 'AbortError';
  return e;
}

/** The outcome for the first of `refs` with a price. One whose lookup failed ends the search: a later one could be another stock. */
async function firstPriced(refs: SymbolRef[], none: string, lookups: Lookups): Promise<Outcome> {
  let problem = none;
  for (const ref of refs) {
    const answer = await lookups.quote(ref);
    if (answer === 'failed') {
      // An unchecked TATASTEEL-BE is stored as TATASTEEL, the name that will have a price once Yahoo answers again.
      const stored = withoutSeries(ref);
      // Only the file's own listing may be stored unchecked: another exchange or an added dot would be a guess.
      if (symbolKey(stored) !== symbolKey(withoutSeries(refs[0]))) return { check: 'missing', problem: PROBLEMS.lookupFailed, retry: true };
      return { check: 'unchecked', problem: PROBLEMS.unchecked, retry: true, ref: stored };
    }
    if (answer === 'currency') problem = PROBLEMS.currency;
    else if (answer !== 'missing') return { check: 'found', ref, name: answer.name, time: answer.time };
  }
  return { check: 'missing', problem };
}

/**
 * The ISIN decides when there is one: it names one security, while the same letters can be two companies on NSE and BSE,
 * and are given to another company after a rename. The symbol is only used when the provider does not know the ISIN.
 */
async function check(symbol: SymbolRef, isin: string, lookups: Lookups): Promise<Outcome> {
  const indian = isIndian(symbol.market);
  if (indian && GOLD_BOND.test(symbol.symbol)) return { check: 'missing', problem: PROBLEMS.goldBond };

  if (isin && symbol.market !== 'CRYPTO') {
    const listing = await lookups.isin(isin);
    // Not offered under its symbol: that could be another company, and nobody would notice.
    if (listing === 'failed') return { check: 'missing', problem: PROBLEMS.lookupFailed, retry: true };
    if (listing !== 'none') {
      return isIndian(listing.market) === indian ? firstPriced([listing], PROBLEMS.noIsin, lookups) : { check: 'missing', problem: PROBLEMS.currency };
    }
  }
  const refs = candidates(symbol);
  if (refs.length > 0) return firstPriced(refs, PROBLEMS.noPrice, lookups);
  if (indian && BSE_CODE.test(symbol.symbol)) return { check: 'missing', problem: PROBLEMS.bseCode };
  // INF is the ISIN of an Indian fund, traded or not, and Yahoo's search does not know all of the traded ones.
  return { check: 'missing', problem: !isin ? PROBLEMS.unreadable : isin.startsWith('INF') ? PROBLEMS.noFund : PROBLEMS.noIsin };
}

/**
 * Turns the symbols and ISINs of a broker file into symbols that have a price here, in the order of the input. Only
 * symbols and ISINs are passed to `deps`. Rejects with an AbortError as soon as `signal` aborts, and never otherwise
 * for a failed lookup: that is what `check` and `problem` are for. The names in the file are compared here, not sent.
 *
 * A price in another currency than the market's is not accepted: buy price and profit would be in different money.
 */
export async function resolveHoldings(holdings: readonly ParsedHolding[], deps: ResolveDeps, opts: ResolveOptions = {}): Promise<ResolvedHolding[]> {
  const { signal, onProgress, now = Date.now } = opts;
  if (signal?.aborted) throw abortError();

  const jobs = new Map<string, { symbol: SymbolRef; isin: string }>();
  const keys = holdings.map((h) => {
    const job = { symbol: tidy(h.symbol, h.market), isin: h.isin?.trim().toUpperCase() ?? '' };
    const key = [job.symbol.market, job.symbol.symbol, job.isin].join('|');
    if (!jobs.has(key)) jobs.set(key, job);
    return key;
  });

  const lookups = new Lookups(deps, signal);
  const outcomes = new Map<string, Outcome>();
  onProgress?.(0, jobs.size);
  const work = mapSettled([...jobs], CONCURRENCY, async ([key, job]) => {
    outcomes.set(key, await check(job.symbol, job.isin, lookups));
    if (!signal?.aborted) onProgress?.(outcomes.size, jobs.size);
  });

  // A request can take 10 seconds to time out; an abort does not wait for it.
  let onAbort: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(abortError());
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    const settled = await Promise.race([work, aborted]);
    for (const r of settled) if (!r.ok) throw r.error;
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }

  const oldest = now() - OLD_PRICE_MS;
  return holdings.map((h, i) => {
    const { check: result, problem, retry, ref = jobs.get(keys[i])!.symbol, name, time } = outcomes.get(keys[i])!;
    const resolved: ResolvedHolding = { ...h, symbol: ref.symbol, market: ref.market, check: result };
    if (problem) resolved.problem = problem;
    if (retry) resolved.retry = retry;
    if (name) resolved.foundName = name;
    if (h.name && name && !isSymbol(h.name, h.symbol) && namesDiffer(h.name, name)) resolved.nameDiffers = true;
    // Without a time from the provider, `time` is that of the request (or 0), which gives no hint.
    if (time && time < oldest) resolved.priceDay = dayIn(ref.market, time);
    return resolved;
  });
}

/** The calendar day of `time` where the market is; coins have none, so UTC. */
function dayIn(market: Market, time: number): string {
  return dateOfDay(localOf(time, isIndian(market) ? istOffset : market === 'US' ? easternOffsetMs : () => 0).day);
}

/** Some files repeat the symbol where the name should be; "NIFTYBEES" says nothing about the fund's real name. */
function isSymbol(name: string, symbol: string): boolean {
  const letters = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return letters(name) === letters(symbol);
}
