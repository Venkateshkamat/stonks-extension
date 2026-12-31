/** Words that say what kind of company or security it is, not which one. */
const NOISE = new Set(
  ('LTD LIMITED INC INCORPORATED CORP CORPORATION CO COMPANY COMPANIES COS PLC LLC LP SA NV AG SE HOLDING HOLDINGS HLDG HLDGS GROUP GRP ' +
    'CLASS CL COM COMMON STOCK SHARE SHARES SHS ORD ADR ADS SPONSORED ETF FUND TRUST TR NEW THE OF AND USD').split(' '),
);

/** Upper-case words. Letters joined by "&" stay together: M&M is MM, S&P 500 is SP 500. */
function words(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f'’.]/g, (c) => (c === '.' ? ' ' : ''))
    .toUpperCase()
    .replace(/\b([A-Z])\s*&\s*([A-Z])(?![A-Z])/g, '$1$2')
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
}

/** The words that tell companies apart, without a share class such as "CL A". */
function meaningful(all: string[]): string[] {
  return all.filter((w, i) => !NOISE.has(w) && !(w.length === 1 && /^(CLASS|CL)$/.test(all[i - 1] ?? '')));
}

/** "MFG" for MANUFACTURING, "INTL" for INTERNATIONAL: its letters in order, with the same first and last one. */
function shortens(short: string, long: string): boolean {
  if (short.length < 3 || short[0] !== long[0] || short.at(-1) !== long.at(-1)) return false;
  let i = 0;
  for (const c of long) if (c === short[i]) i++;
  return i === short.length;
}

const sameWord = (own: string, found: string): boolean => own === found || (own.length >= 3 && found.startsWith(own)) || shortens(own, found);

/** "SBI" for State Bank of India. The legal words count too: the L of BHEL is "Limited". */
function isInitialsOf(short: string, all: string[]): boolean {
  const initials = all.filter((w) => !/^(THE|OF|AND)$/.test(w)).map((w) => w[0]).join('');
  return short.length >= 2 && initials.startsWith(short);
}

/**
 * True when the name in a broker's file and the name of the listing found for it clearly do not belong together. It is
 * only a hint to look twice, so anything doubtful counts as the same. One shared word is enough when a name has only
 * that word, but not otherwise: Zeal Aqua and Zeal Global Services are two companies. Brokers cut names off, data
 * providers do not: "MICROSO" may be Microsoft, while "ARbit" is not Arbitrum.
 */
export function namesDiffer(own: string, found: string): boolean {
  const allOwn = words(own);
  const allFound = words(found);
  const a = meaningful(allOwn);
  const b = meaningful(allFound);
  if (a.length === 0 || b.length === 0) return false;
  const joinedA = a.join('');
  const joinedB = b.join('');
  if (joinedA === joinedB || (joinedA.length >= 3 && joinedB.startsWith(joinedA))) return false;
  if (isInitialsOf(joinedA, allFound) || isInitialsOf(joinedB, allOwn) || (a[0].length >= 3 && isInitialsOf(a[0], allFound))) return false;

  const left = [...b];
  let shared = 0;
  for (const w of a) {
    const i = left.findIndex((x) => sameWord(w, x));
    if (i < 0) continue;
    left.splice(i, 1);
    shared++;
  }
  const fewest = Math.min(a.length, b.length);
  return fewest === 1 ? shared === 0 : shared < 2 || shared * 2 < fewest;
}
