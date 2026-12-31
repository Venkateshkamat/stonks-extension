import { Currency, Market } from './types';

export function nativeCurrency(market: Market): Currency {
  return market === 'NSE' || market === 'BSE' ? 'INR' : 'USD';
}

/**
 * Normalizes user input to a bare uppercase symbol, stripping exchange
 * suffixes the user may have typed (RELIANCE.NS, BTC-USD, ...).
 */
export function normalizeSymbol(input: string, market: Market): string {
  let s = input.trim().toUpperCase();
  if (market === 'NSE') s = s.replace(/\.NS$/, '');
  else if (market === 'BSE') s = s.replace(/\.BO$/, '');
  else if (market === 'CRYPTO') s = s.replace(/-USD$/, '');
  return s;
}

/** Returns an error message, or undefined when the (normalized) symbol looks valid. */
export function validateSymbol(input: string, market: Market): string | undefined {
  const s = normalizeSymbol(input, market);
  if (!s) return 'Enter a symbol';
  if (s.length > 20) return 'Symbol is too long';
  if (!/^[A-Z0-9][A-Z0-9.&_-]*$/.test(s)) return 'Symbol may only contain letters, digits and . & _ -';
  return undefined;
}

/** Identity of a listing (market + bare symbol), shared by all lots of it: "NSE:RELIANCE". */
export function symbolKey(ref: { symbol: string; market: Market }): string {
  return `${ref.market}:${normalizeSymbol(ref.symbol, ref.market)}`;
}

/**
 * Coins that Yahoo lists under their ticker followed by a number: Arbitrum is ARB11841-USD. The plain ticker either has
 * no price there or is an unrelated coin with the same letters (ARB-USD is "ARbit", TON-USD "TON Token"). Every entry
 * was compared by name and price with what Coinbase or CoinGecko says about the ticker, in December 2026 (GMT and MAGIC
 * by price: Yahoo calls STEPN's coin "GMT", and Magic by its project, Treasure).
 */
const YAHOO_COIN_NUMBERS: Readonly<Record<string, number | undefined>> = {
  ACS: 23195, AERO: 29270, AI: 39883, ALT: 29073, APT: 21794, ARB: 11841, ARX: 39970, ASTER: 36341, ATH: 30083, AURORA: 14803, AXIS: 42525,
  AXL: 17799, BAN: 33881, BASECAT: 41902, BILL: 39545, BIO: 34812, BIRB: 19765, BLEND: 39666, BNKR: 37545, BR: 36063, CC: 37263, CHIP: 39870, COMP: 5692, COOKIE: 31838,
  CORE: 23254, COW: 19269, CP: 41874, CTR: 39916, DATA: 35626, DBR: 31528, DEEP: 33391, DEGEN: 30096, DRB: 41909, DRIFT: 31278, DRV: 35014,
  EDGE: 36288, ERA: 37374, ESP: 39548, FORT: 20622, GFI: 13967, GIGA: 30063, GMT: 18069, GRASS: 32956, GRT: 6719, GST: 16352, GTC: 10052, HFT: 22461,
  HONEY: 22850, HYPE: 32196, HYPER: 36281, IMX: 10603, INX: 39461, IO: 29835, JUP: 29210, KAT: 38769, L3: 32470, LA: 36510, LAYER: 35429, LIT: 39125,
  M: 35491, MAGIC: 14783, MASK: 8536, ME: 32197, MEGA: 38770, MET: 38353, META: 38146, MNT: 27075, MON: 30495, MOODENG: 33093, MORPHO: 34104,
  NOM: 38464, O: 40092, OPN: 39564, PEARL: 41876, PENGU: 34466, PEPE: 24478, PI: 35697, POL: 28321, POPCAT: 28782, PRIME: 23711, PRL: 39797,
  PROS: 39682, PUMP: 36507, QI: 9288, RAIN: 38341, RARE: 11294, RAVE: 38967, RED: 21707, RSC: 27054, S: 32684, SAFE: 21585, SENT: 38868, SHDW: 16868,
  SIGN: 35600, SKR: 39377, SKY: 33038, SPK: 36569, SPX: 28081, STABLE: 38892, STRK: 22691, STX: 4847, SUI: 20947, SUP: 39562, SUPER: 8290, TAO: 22974,
  TON: 11419, TOSHI: 27750, TREE: 37495, TROLL: 36313, TRUMP: 35336, TRUST: 38863, U: 39120, UNI: 7083, UP: 39552, USD1: 36148, USDE: 29470,
  USDF: 35721, USDG: 33793, USDS: 33039, USDY: 29256, USELESS: 36828, VVV: 35509, WAL: 36119, WCT: 33152, WELL: 20734, WLFI: 33251, XCN: 18679,
  ZK: 24091, ZKC: 38371, ZKP: 39035, ZORA: 35931, ZRO: 26997,
};

export function yahooSymbol(symbol: string, market: Market): string {
  const s = normalizeSymbol(symbol, market);
  switch (market) {
    case 'NSE':
      return `${s}.NS`;
    case 'BSE':
      return `${s}.BO`;
    case 'CRYPTO':
      return `${s}${YAHOO_COIN_NUMBERS[s] ?? ''}-USD`;
    case 'US':
      // Yahoo uses '-' for share classes (BRK.B -> BRK-B).
      return s.replace(/\./g, '-');
  }
}

/** Finnhub free tier only covers US stocks and crypto. */
export function finnhubSupports(market: Market): boolean {
  return market === 'US' || market === 'CRYPTO';
}

export function finnhubSymbol(symbol: string, market: Market): string | undefined {
  const s = normalizeSymbol(symbol, market);
  switch (market) {
    case 'US':
      return s;
    case 'CRYPTO':
      return `BINANCE:${s}USDT`;
    default:
      return undefined;
  }
}

/** Portfolio subsets that are shown / totalled separately: stocks (NSE, BSE, US) and crypto. */
export type PortfolioGroup = 'stocks' | 'crypto';
export const PORTFOLIO_GROUPS: readonly PortfolioGroup[] = ['stocks', 'crypto'];

export function marketGroup(market: Market): PortfolioGroup {
  return market === 'CRYPTO' ? 'crypto' : 'stocks';
}
