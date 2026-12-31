/** Tells symbols from everything else brokers put into a symbol column: options, bonds, cash, totals and names. */

const US_SYMBOL = /^([A-Z][A-Z0-9]{0,5})(?:[./-]([A-Z]{1,2}|PR[A-Z]?)| ([A-Z]|PR[A-Z]?|WS))?$/;
const INDIAN_SYMBOL = /^(?=.*[A-Z])[A-Z0-9][A-Z0-9&_-]{0,19}$/;
const COIN = /^(?=.*[A-Z])[A-Z0-9]{1,15}$/;
const FIVE_DIGITS = /\d{5}/;

/** Longer cells are no symbols. They are not matched at all: some patterns take seconds on a very long run of one sign. */
const MAX_CELL = 64;

/** A US ticker, with its share class written the way it is stored: BRK/B, BRK B and BRK-B are BRK.B. */
export function usSymbol(cell: string): string | undefined {
  const m = cell.length > MAX_CELL ? null : US_SYMBOL.exec(cell);
  if (!m || FIVE_DIGITS.test(m[1])) return undefined;
  const shareClass = m[2] ?? m[3];
  return shareClass ? `${m[1]}.${shareClass}` : m[1];
}

/** An NSE or BSE symbol by letters. A series such as -BE stays: it is dealt with when the symbol is looked up. */
export function indianSymbol(cell: string): string | undefined {
  if (cell.length > MAX_CELL) return undefined;
  const s = cell.replace(/[*#]+$/, '').trim();
  return INDIAN_SYMBOL.test(s) && !FIVE_DIGITS.test(s) ? s : undefined;
}

export function coinSymbol(cell: string): string | undefined {
  const s = cell.toUpperCase();
  return COIN.test(s) && !FIVE_DIGITS.test(s) ? s : undefined;
}

export function parseIsin(cell: string): string | undefined {
  const s = cell.toUpperCase();
  return /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(s) ? s : undefined;
}

export function isTotal(text: string): boolean {
  return /^(?:(?:grand|sub|account|accounts|portfolio|positions?|holdings?|net|overall)[ -]*)?totals?(?: value| valuation)?\s*:?$/i.test(text);
}

const ISO_CODES = new Set(
  ('AED AFN AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY CNH COP CRC CUP CVE CZK DJF DKK DOP DZD ' +
    'EGP ERN ETB EUR FJD FKP GBP GBX GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS ILA IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP ' +
    'LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR ' +
    'SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TRY TTD TWD TZS UAH UGX UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZAC ZMW').split(' '),
);

/** Whether a word is the code of a currency other than the dollar and the rupee, which `moneyIn` knows. */
export const isForeignCode = (word: string): boolean => ISO_CODES.has(word.toUpperCase());

/** Money market funds have five letters that end in XX (SPAXX, VMFXX, SWVXX): their price is always 1, so they are cash. */
export function isMoneyMarketFund(symbol: string): boolean {
  return /^[A-Z]{3}XX$/.test(symbol) || symbol === 'FCASH';
}

/** Bonds have no ticker; brokers show their CUSIP: 912797LB1. */
export function isCusip(cell: string): boolean {
  return /^(?=.*\d)[0-9A-Z]{8}\d$/.test(cell);
}

/** AAPL250620C240, "AAPL 01/17/2025 230.00 C", "NVDA Jan 16 '26 $150 Call", "CALL APPLE INC $230". */
export function isOption(text: string): boolean {
  return (
    /^-?[A-Z.]{1,6}\d? *\d{6}[CP]\d/.test(text) ||
    /\d [CP]$/.test(text) ||
    /^(?:call|put)\b.*\d/i.test(text) ||
    // Not just "call" after a number: there are funds called "S&P 500 Covered Call".
    /\$[\d.,]+ (?:call|put)\b/i.test(text)
  );
}

export function isBondText(text: string): boolean {
  return /\b(?:treas(?:ury)?|t-?bills?|bills?|notes?|bonds?|cpn|coupon|debentures?|ncd|cd|gilt)\b|\d%/i.test(text);
}

export function isFundText(text: string): boolean {
  return /\b(?:funds?|pool|trust|target|index|idx|growth|direct plan|regular plan|idcw)\b/i.test(text);
}

/** Government securities (IN0...) and company debt (INE + issuer + 07 or 08): there are no prices for them here. IN9 are shares (DVR, partly paid). */
export function isIndianBondIsin(isin: string | undefined): boolean {
  return isin !== undefined && /^IN(?:[0-8]|E[A-Z0-9]{4}0[78])/.test(isin);
}

/** The NSE series of government securities, T-bills and debentures: 736GS2052-GS, 364D120325-TB, XYZ-N5. */
export function isIndianBondSymbol(symbol: string): boolean {
  return /-(?:GS|SG|TB|[NYZ][0-9A-Z])$/.test(symbol);
}
