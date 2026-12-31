import { Currency, Market } from '../types';
import { nativeCurrency } from '../symbols';
import { accountLabel, safeName } from './accounts';
import { FileBuilder, MAX_HOLDINGS } from './brokers/builder';
import { coinSymbol, indianSymbol, isBondText, isCusip, isForeignCode, isMoneyMarketFund, isOption, isTotal, parseIsin, usSymbol } from './brokers/instruments';
import { cellAt, Columns, endsInNumbers, HEADER_ROWS, isRepeatedHeader, isSingleCell, withoutShift } from './brokers/table';
import { ImportFileError } from './fileError';
import { ColumnMapping, ParsedFile, Sheet } from './types';
import { normalizeHeader, parseAmount } from './values';

type Field = 'symbol' | 'isin' | 'quantity' | 'price' | 'totalCost' | 'date' | 'account';

/**
 * Titles that say what a column holds, best first, in the form that `plainTitle` gives. Market prices are left out on
 * purpose, and so are titles that can mean one ("price", "share price", "cost"): a wrong purchase price looks right on
 * screen, an empty choice does not. moomoo's "diluted cost" is not the price paid either.
 */
const TITLES: Record<Field, string[]> = {
  symbol: ['symbol', 'ticker', 'ticker symbol', 'stock symbol', 'trading symbol', 'tradingsymbol', 'nse symbol', 'nse code', 'security symbol', 'instrument', 'scrip', 'scrip code', 'coin', 'asset', 'stock', 'security', 'code'],
  isin: ['isin', 'isin code', 'isin no', 'isin number'],
  quantity: ['quantity', 'qty', 'total quantity', 'total qty', 'shares', 'units', 'number of shares', 'no. of shares', 'no of shares', 'shares held', 'quantity held', 'holding quantity', 'holding qty', 'current qty', 'net qty', 'quantity available', 'available quantity', 'available qty', 'position', 'quantity transacted'],
  price: [
    ...['price', 'cost', 'buy price', 'buying price', 'purchase price', 'cost price', 'cost basis', 'cost per share', 'cost share', 'trading price', 'trade price', 'unit cost', 'price paid', 'entry price', 'buy rate', 'rate', 'open price'].map((t) => `avg ${t}`),
    ...['cost per share', 'cost share', 'cost per unit', 'cost basis per share', 'cost basis share', 'cost basis per unit', 'cost basis price', 'costbasisprice', 'unit cost', 'price paid', 'price paid per share', 'purchase price', 'purchase price per share', 'purchase price per unit', 'purchase rate'],
    ...['buy price', 'buying price', 'buy price per share', 'buy avg', 'buy rate', 'cost price', 'entry price', 'acquisition price', 'avg'],
  ],
  totalCost: ['total cost', 'cost basis total', 'total cost basis', 'cost basis', 'cost basis money', 'costbasismoney', 'invested value', 'invested amount', 'amount invested', 'total invested', 'invested', 'buy value', 'buy amount', 'purchase value', 'purchase amount', 'purchase cost', 'value at cost', 'cost value', 'book value', 'book cost', 'holding cost'],
  date: ['purchase date', 'buy date', 'date acquired', 'acquisition date', 'acquired', 'acq dt', 'date of purchase', 'date purchased', 'purchased', 'date bought', 'open date', 'opened', 'trade date', 'date'],
  account: ['account name', 'account nickname', 'account', 'portfolio', 'account number', 'account no', 'account id', 'account #'],
};
const FIELDS = Object.keys(TITLES) as Field[];
const FIELD_OF = new Map(FIELDS.flatMap((field) => TITLES[field].map((title, rank) => [title, { field, rank }] as const)));

/** 'Average_Cost ($)' -> 'avg cost', 'Avg. Price' -> 'avg price' */
export function plainTitle(cell: string): string {
  return normalizeHeader(cell.slice(0, 200))
    .replace(/_/g, ' ')
    .replace(/\b(?:average|avg)\b\.?/g, 'avg')
    .replace(/ ?\/ ?/g, ' ')
    .replace(/[()$₹]/g, ' ')
    .replace(/ (?:in )?(?:usd|inr|rs\.?) *$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The most likely table of an unknown file and what its columns hold. Fields that are not clear stay empty for the user to fill in. */
export function guessColumns(sheets: readonly Sheet[], fileName = ''): ColumnMapping {
  let best = { sheet: 0, headerRow: 0, score: -1, fields: new Map<Field, number>() };
  sheets.forEach(({ rows }, sheet) => {
    for (let headerRow = 0; headerRow < Math.min(rows.length, HEADER_ROWS); headerRow++) {
      const fields = fieldsOf(rows[headerRow]);
      let score = fields.size;
      if (fields.has('quantity')) score += 2;
      if (fields.has('symbol') || fields.has('isin')) score += 2;
      if (fields.has('price') || fields.has('totalCost')) score += 2;
      if (score > best.score) best = { sheet, headerRow, score, fields };
    }
  });
  // No title anywhere and numbers in the first row: there is no row of titles, and the first holding must not be taken for one.
  const bare = best.fields.size === 0 ? sheets.findIndex(({ rows }) => rows.find((row) => !isSingleCell(row))?.some((cell) => parseAmount(cell) !== undefined)) : -1;
  if (bare >= 0) best = { sheet: bare, headerRow: -1, score: 0, fields: new Map() };
  const { sheet, headerRow, fields } = best;
  const broker = guessBroker(fileName);
  const market = CRYPTO_BROKERS.has(broker) ? 'CRYPTO' : guessMarket(sheets[sheet]?.rows ?? [], headerRow, fields, fileName);
  const mapping: ColumnMapping = { sheet, headerRow, market, broker };
  for (const [field, column] of fields) mapping[field] = column;
  return mapping;
}

function fieldsOf(row: readonly string[]): Map<Field, number> {
  const found = new Map<Field, { column: number; rank: number }>();
  const titles = row.slice(0, 200).map(plainTitle);
  titles.forEach((title, column) => {
    const hit = FIELD_OF.get(title);
    // ICICI's "Stock Symbol" is a code of its own and can be the symbol of a different company. Its ISIN is safe.
    if (!hit || (title === 'stock symbol' && titles.includes('isin code'))) return;
    const known = found.get(hit.field);
    if (!known || hit.rank < known.rank) found.set(hit.field, { column, rank: hit.rank });
  });
  return new Map([...found].map(([field, { column }]) => [field, column]));
}

function guessMarket(rows: readonly string[][], headerRow: number, fields: ReadonlyMap<Field, number>, fileName: string): Market {
  const header = rows[headerRow] ?? [];
  const titles = header.map(plainTitle);
  const votes = new Map<Market, number>();
  const vote = (market: Market, n = 1): void => void votes.set(market, (votes.get(market) ?? 0) + n);
  const currency = currencyColumn(header);
  const exchange = titles.findIndex((t) => t === 'exchange');
  for (const row of rows.slice(headerRow + 1, headerRow + 51)) {
    const listing = splitSymbol(cellAt(row, fields.get('symbol')));
    if (listing.market) vote(listing.market, 2);
    const isin = parseIsin(cellAt(row, fields.get('isin')));
    if (isin) vote(isin.startsWith('IN') ? 'NSE' : 'US');
    const money = cellAt(row, currency).toUpperCase();
    if (money === 'INR') vote('NSE');
    if (money === 'USD') vote('US');
    const place = cellAt(row, exchange < 0 ? undefined : exchange).toUpperCase();
    if (place === 'NSE' || place === 'BSE') vote(place, 2);
    for (const cell of row.slice(0, 50)) {
      if (/^[-+(]?₹|^Rs\b/.test(cell)) vote('NSE', 0.2);
      else if (/^[-+(]?\$/.test(cell)) vote('US', 0.1);
    }
  }
  if (header.some((cell) => /₹|\bINR\b/.test(cell)) || titles.includes('ltp') || titles.includes('nse symbol')) vote('NSE');
  if (titles.includes('coin') || /crypto/i.test(fileName)) vote('CRYPTO', 60);
  let market: Market = 'US';
  for (const [m, n] of votes) if (n > (votes.get(market) ?? 0)) market = m;
  return market;
}

/** Names that are clear in a file name. Only these are ever used: the rest of a file name can hold an account number. */
const BROKERS: ReadonlyArray<[pattern: RegExp, name: string]> = [
  [/fidelity/, 'Fidelity'], [/schwab/, 'Schwab'], [/robin ?hood/, 'Robinhood'], [/e ?trade\b/, 'E*TRADE'], [/merrill/, 'Merrill'],
  [/interactive ?brokers|\bibkr\b/, 'Interactive Brokers'], [/j ?p ?morgan|\bchase\b/, 'J.P. Morgan / Chase'], [/tasty ?trade|tastyworks/, 'tastytrade'], [/coinbase/, 'Coinbase'],
  [/vanguard/, 'Vanguard'], [/webull/, 'Webull'], [/moomoo/, 'moomoo'], [/\bsofi\b/, 'SoFi'], [/firstrade/, 'Firstrade'], [/\bally\b/, 'Ally Invest'], [/wells ?fargo/, 'Wells Fargo'], [/e ?toro\b/, 'eToro'],
  [/kraken/, 'Kraken'], [/binance/, 'Binance'], [/\bgemini\b/, 'Gemini'], [/coindcx/, 'CoinDCX'], [/coinswitch/, 'CoinSwitch'], [/wazirx/, 'WazirX'], [/zeb ?pay/, 'ZebPay'], [/ku ?coin/, 'KuCoin'], [/\bcrypto com\b/, 'Crypto.com'],
  [/zerodha|\bkite\b/, 'Zerodha'], [/groww/, 'Groww'], [/angel ?one/, 'Angel One'], [/upstox/, 'Upstox'], [/icici/, 'ICICI Direct'], [/fyers/, 'Fyers'], [/\bdhan\b/, 'Dhan'],
  [/hdfc ?(?:sec|sky)/, 'HDFC Securities'], [/kotak/, 'Kotak Securities'], [/motilal/, 'Motilal Oswal'], [/share ?khan/, 'Sharekhan'], [/ind ?money/, 'INDmoney'], [/paytm/, 'Paytm Money'],
];

/** Their files list coins. BTC and ETH are also the tickers of funds in the US, at a very different price. */
const CRYPTO_BROKERS = new Set(['Coinbase', 'Kraken', 'Binance', 'Gemini', 'CoinDCX', 'CoinSwitch', 'WazirX', 'ZebPay', 'KuCoin', 'Crypto.com']);

function guessBroker(fileName: string): string {
  const words = fileName.slice(0, 300).toLowerCase().replace(/[^a-z]+/g, ' ');
  return BROKERS.find(([pattern]) => pattern.test(words))?.[1] ?? 'Other';
}

function currencyColumn(header: readonly string[]): number | undefined {
  const i = header.findIndex((cell) => /^(?:currency(?: code)?|ccy|curr?)$/.test(plainTitle(cell)));
  return i < 0 ? undefined : i;
}

/** What Yahoo and others put after the symbols of exchanges that are not supported: ASML.AS, 7203.T, SHOP.TO. */
const FOREIGN_SUFFIX = /\.(?:AS|AT|AX|BA|BE|BK|BR|CN|CO|DE|DU|F|HE|HK|IL|IR|IS|JK|JO|KL|KQ|KS|L|LS|MC|MI|MU|MX|NE|NZ|OL|PA|PR|QA|SA|SG|SI|SN|SR|SS|ST|SW|SZ|T|TA|TO|TW|TWO|V|VI|VN|WA|XETRA)$/;

/** Splits off an exchange that is written with the symbol; the exchange says more than the market chosen for the file. */
function splitSymbol(cell: string): { symbol: string; market?: Market; isForeign?: boolean } {
  // Symbols typed in small letters are fine. Mixed case is a name: "Apple" must not become APPLE.
  const s = cell === cell.toLowerCase() ? cell.toUpperCase() : cell;
  const prefix = /^(NSE|BSE|NYSE|NASDAQ|AMEX|US)[:.](?=[A-Z0-9])(.+)$/.exec(s);
  if (prefix) return { symbol: prefix[2], market: prefix[1] === 'NSE' || prefix[1] === 'BSE' ? prefix[1] : 'US' };
  const suffix = /^(.+?)(\.NS|\.BO|[-/]USD)$/.exec(s);
  if (suffix) return { symbol: suffix[1], market: suffix[2] === '.NS' ? 'NSE' : suffix[2] === '.BO' ? 'BSE' : 'CRYPTO' };
  return { symbol: s, isForeign: FOREIGN_SUFFIX.test(s) };
}

function readSymbol(symbol: string, market: Market): string | undefined {
  if (market === 'US') return usSymbol(symbol);
  if (market === 'CRYPTO') return coinSymbol(symbol);
  // BSE also has a number for each stock. It is the only kind of number that can be a symbol.
  return /^[5-9]\d{5}$/.test(symbol) ? symbol : indianSymbol(symbol);
}

type Money = Currency | 'other';
const MONEY_NAMES: Record<Money, string> = { INR: 'rupees', USD: 'US dollars', other: 'another currency' };

/** What a price title has in brackets: "(SEK)", "(in NOK)", and "(p)" for pence. Codes are written in capitals. */
function foreignInBrackets(title: string): boolean {
  return [...title.slice(0, 200).matchAll(/\(([^()]*)\)/g)].some(
    ([, inside]) => inside.trim() === 'p' || (inside.match(/[A-Za-z]+/g) ?? []).some((word) => /^(?:[A-Z]{3}|GBp|GBx|ZAc)$/.test(word) && isForeignCode(word)),
  );
}

/** A column that holds the currency and nothing else, so that any word in it that is not known is another currency. */
const CURRENCY_ONLY = /^(?:(?:price |cost |trade |local )?(?:currency|ccy)(?: code| primary)?|currencyprimary|currency price(?: share)?|curr?)$/;

/** Dollars and rupees of other countries. A "dollar" alone or after "US" is the US one. */
const OTHER_DOLLARS =
  /(?<![a-z])(?:canada|canadian|cdn|can|ca|australia|australian|aus|au|hong[ -]?kong|hk|singapore|singaporean|sg|new[ -]zealand|nz|new taiwan|taiwan|taiwanese|bahamian|barbados|barbadian|belize|bermuda|bermudian|brunei|cayman(?: islands)?|east caribbean|fiji|fijian|guyana|guyanese|jamaica|jamaican|liberian|namibian|solomon(?: islands)?|surinamese|trinidad(?: and tobago)?|zimbabwean) ?dollars?/gi;
const OTHER_RUPEES = /(?<![a-z])(?:pakistan|pakistani|sri ?lanka|sri ?lankan|nepal|nepalese|nepali|mauritius|mauritian|seychelles|seychellois|maldivian) ?rupees?/gi;

const ACCOUNT_CURRENCY = /^(?:base|account|home|reporting) ?(?:currency|ccy)\b/;

/** The currencies that a title or an amount names, by sign or by code. */
function moneyIn(text: string): Money[] {
  // "C$", "HK$" and "Canadian Dollar" are other dollars.
  const s = text
    .slice(0, 200)
    .replace(/us\$/gi, '$')
    .replace(/(?<![a-z])(?:cdn ?|(?:c|ca|can|a|au|hk|nz|s|sg|r|mx|nt))\$/gi, '€')
    .replace(OTHER_DOLLARS, '€')
    .replace(OTHER_RUPEES, '€');
  const found: Money[] = [];
  if (/₹|(?<![a-z])(?:inr|rs|rupees?)(?![a-z])/i.test(s)) found.push('INR');
  if (/\$|(?<![a-z])(?:usd[tc]?|dollars?)(?![a-z])/i.test(s)) found.push('USD');
  if (/[€£¥]|(?<![a-z])(?:eur|gbp|gbx|jpy|chf|cad|aud|sgd|hkd|cny|aed|rupiah)(?![a-z])/i.test(s)) found.push('other');
  return found;
}

/** Exchanges in India that list in rupees and do not always say so in their files. */
const RUPEE_BROKERS = /coin ?(?:dcx|switch)|wazirx|zeb ?pay/i;

/**
 * The currencies a row's price is in, going by its own column and the Currency column. When neither says anything, a
 * broker that deals in rupees, or a table that speaks of rupees and nowhere of dollars, means rupees.
 */
function moneyOf(row: readonly string[], header: readonly string[], priced: readonly number[], named: ReadonlyArray<number | undefined>, broker: string): Money[] {
  const said: Money[] = [];
  const ofAccount: Money[] = [];
  header.forEach((cell, column) => {
    const title = plainTitle(cell);
    const code = cellAt(row, column);
    // A list of coins can have "Currency" above its symbols.
    if (named.includes(column) || !/currency|\bccy\b|^curr?$/.test(title) || code === '') return;
    const list = ACCOUNT_CURRENCY.test(title) ? ofAccount : said;
    const found = moneyIn(code);
    if (found.length > 0) list.push(...found);
    // Other titles with the word can hold anything: "Currency Hedged", "Currency Gain".
    else if (CURRENCY_ONLY.test(title) || isForeignCode(code)) list.push('other');
  });
  // What the account is kept in says something about the price only when no other column names a currency.
  if (said.length === 0) said.push(...ofAccount);
  for (const column of priced) {
    const title = header[column] ?? '';
    said.push(...moneyIn(title), ...moneyIn(cellAt(row, column)));
    if (foreignInBrackets(title)) said.push('other');
  }
  if (said.length > 0) return said;
  if (RUPEE_BROKERS.test(broker)) return ['INR'];
  // Only marks that cannot be mistaken: RS is also a ticker, and a title such as "RS Rating" has nothing to do with money.
  // "current_value_inr" counts too.
  const titles = header.filter((title) => /₹|(?<![a-z])(?:inr|usd)(?![a-z])|\(Rs\.?\)|\bin Rs\b|rupee|\$/i.test(title));
  const elsewhere = [...titles, ...row.filter((cell) => parseAmount(cell) !== undefined)].flatMap(moneyIn);
  return elsewhere.includes('INR') && !elsewhere.includes('USD') ? ['INR'] : [];
}

const EXCHANGES: ReadonlyArray<[pattern: RegExp, market: Market]> = [
  [/^(?:X?NSE|NSI|NATIONAL STOCK EXCHANGE(?: OF INDIA)?$)\b/, 'NSE'],
  [/^(?:X?BSE|X?BOM|BOMBAY)\b/, 'BSE'],
  [/^(?:NASDAQ(?:GS|GM|CM|NM)?|XNAS|NMS|NGS|NGM|NCM|NYSE(?:ARCA|AMERICAN|MKT)?|XNYS|NYQ|ARCA|ARCX|PCX|AMEX|XASE|ASE|BATS|CBOE|IEX|OTC[A-Z]*|PINK|NEW YORK STOCK EXCHANGE|US)\b/, 'US'],
];

/** Exchanges that are not supported, for columns whose title does not promise an exchange. */
const FOREIGN_EXCHANGES = /^(?:TSXV?|TORONTO|NEO|CSE|LSE|LON|LONDON|XLON|XTSE|ASX|XASX|FRA|FWB|XFRA|XETRA|XETR|ETR|IBIS|SWX|SIX|EBS|TSE|JPX|XTKS|HKEX|HKG|XHKG|SEHK|SGX|EPA|XPAR|SBF|AMS|XAMS|AEB|EURONEXT|BIT|BVME|BME|STO|OSL|CPH|HEL|KRX|KOSDAQ|TWSE|SSE|SZSE|B3|BMV|JSE|NZX|VIE|WSE|MOEX|TASE|VENTURE)\b/;

/**
 * What an Exchange column says about one row. A column such as "Market" (`isSure` false) can hold other things, so there
 * only the names of exchanges count.
 */
function exchangeOf(cell: string, isSure: boolean): { market?: Market; isForeign?: boolean } {
  const name = cell.slice(0, 60).toUpperCase().replace(/[_-]+/g, ' ').trim();
  // SMART is how Interactive Brokers routes an order, not where a stock is listed. "US" in a Market column is no exchange.
  if (name === '' || name === 'SMART' || (!isSure && name === 'US')) return {};
  const market = EXCHANGES.find(([pattern]) => pattern.test(name))?.[1];
  if (market) return { market };
  return isSure || FOREIGN_EXCHANGES.test(name) ? { isForeign: true } : {};
}

/** For a table without titles: how many cells most rows have. */
function usualWidth(rows: readonly string[][]): number {
  const counts = new Map<number, number>();
  for (const row of rows) {
    if (isSingleCell(row)) continue;
    let width = row.length;
    while (row[width - 1] === '') width--;
    counts.set(width, (counts.get(width) ?? 0) + 1);
  }
  return [...counts].sort(([a, m], [b, n]) => n - m || a - b)[0]?.[0] ?? 0;
}

/**
 * Reads a file with the columns the user confirmed. Every row is a holding of its own, because a file with purchase
 * dates lists single purchases. Throws an ImportFileError when a column is missing or there are too many holdings.
 */
export function applyColumns(sheets: readonly Sheet[], mapping: ColumnMapping): ParsedFile {
  const rows = sheets[mapping.sheet]?.rows;
  const hasStock = mapping.symbol !== undefined || mapping.isin !== undefined;
  const hasCost = mapping.price !== undefined || mapping.totalCost !== undefined;
  if (!rows || !hasStock || mapping.quantity === undefined || !hasCost) {
    throw new ImportFileError('Choose the columns with the symbol or ISIN, the quantity, and the purchase price or total cost.');
  }
  const header = rows[mapping.headerRow] ?? [];
  const body = rows.slice(mapping.headerRow + 1);
  // The user can choose a column without a title, so what is chosen counts as part of the table.
  const chosen = [mapping.symbol, mapping.isin, mapping.quantity, mapping.price, mapping.totalCost, mapping.date, mapping.account].filter((column) => column !== undefined);
  const width = Math.max(header.length > 0 ? new Columns(header).width : usualWidth(body), ...chosen.map((column) => column + 1));
  const numbersLast = endsInNumbers(body, width);
  const data = body.map((row) => withoutShift(row, width, mapping.quantity, numbersLast));
  const titles = header.map(plainTitle);
  const exchanges = titles.flatMap((t, column) => {
    const isSure = /^(?:exchange|exch|listing exchange|exchange name|stock exchange|primary exchange)$/.test(t);
    return isSure || /^(?:market|exchange code|listing)$/.test(t) ? [{ column, isSure }] : [];
  });
  const side = titles.findIndex((t) => /^(?:side|position side|long short)$/.test(t));
  const priced = [mapping.price, mapping.totalCost].filter((column) => column !== undefined);
  const dayFirst = isDayFirst(data, mapping);
  const file = new FileBuilder(safeName(mapping.broker, 40) || 'Other', false);
  let added = 0;
  let wrongMoney: { money: Money; market: Market } | undefined;

  for (const row of data) {
    if (isSingleCell(row) || isRepeatedHeader(row, header)) continue;
    const cell = cellAt(row, mapping.symbol);
    const isin = parseIsin(cellAt(row, mapping.isin));
    const quantityCell = cellAt(row, mapping.quantity);
    const first = row.find((c) => c !== '') ?? '';
    if (isTotal(first) || isTotal(cell)) continue;
    // The header can be there again, above the next account.
    if (mapping.symbol !== undefined && cell !== '' && cell === header[mapping.symbol]) continue;
    if (cell === '' && !isin && quantityCell === '') continue;

    const quantity = parseAmount(quantityCell);
    if (quantity === 0) continue;
    const [unitPrice, totalCost] = [parseAmount(cellAt(row, mapping.price)), parseAmount(cellAt(row, mapping.totalCost))];
    const account = { name: accountLabel(cellAt(row, mapping.account)) };
    const listing = splitSymbol(cell);
    const places = exchanges.map(({ column, isSure }) => exchangeOf(cellAt(row, column), isSure));
    const place = { market: places.find((p) => p.market)?.market, isForeign: places.some((p) => p.isForeign) };
    const market = listing.market ?? place.market ?? mapping.market;
    const symbol = readSymbol(listing.symbol, market);
    const currencies = moneyOf(row, header, priced, [mapping.symbol, mapping.isin], mapping.broker);
    const money = currencies.find((m) => m !== nativeCurrency(market));
    const label = cell || isin || first;

    if (isCash(cell, market, unitPrice ?? totalCost)) file.skip(label, 'cash', account);
    // On a coin, an exchange says where it is held, not what it is.
    else if ((listing.isForeign && market === 'US') || (place.isForeign && market !== 'CRYPTO')) file.skip(label, 'other-market', account);
    else if (listing.market && place.market && nativeCurrency(listing.market) !== nativeCurrency(place.market)) file.skip(label, 'unreadable', account);
    // A price in rupees or yen must not be taken for one in dollars.
    else if (money) {
      wrongMoney = { money, market };
      file.skip(label, 'other-market', account);
    }
    // An Indian ISIN with a price that does not say its currency is surely not one in dollars.
    else if (market === 'US' && isin?.startsWith('IN') && !currencies.includes('USD')) file.skip(label, 'other-market', account);
    else if (side >= 0 && /^short$/i.test(cellAt(row, side))) file.skip(label, 'short', account);
    else if (!symbol && isOption(cell)) file.skip(label, 'option', account);
    else if (!symbol && !isin) file.skip(label, isCusip(cell) || isBondText(cell) ? 'bond' : 'unreadable', account);
    else {
      added++;
      file.add({ account, symbol: symbol ?? '', isin, market, quantity, unitPrice, totalCost, label, buyDate: cellAt(row, mapping.date), dayFirst });
    }
  }
  if (added === 0 && wrongMoney) {
    const { money, market } = wrongMoney;
    const needs = market === 'CRYPTO' ? 'coins can only be imported with prices in US dollars' : `the market chosen needs ${MONEY_NAMES[nativeCurrency(market)]}`;
    file.note(`The prices in this file are in ${MONEY_NAMES[money]}, but ${needs}, so nothing was read.`);
  }
  const parsed = file.build();
  // Every row counts here: a file can list each purchase of a stock.
  const problem = tooManyHoldings(parsed, 'rows with holdings');
  if (problem) throw new ImportFileError(problem);
  return parsed;
}

/** A message for the user when a file has more holdings than can be imported. */
export function tooManyHoldings(file: ParsedFile, counted = 'holdings'): string | undefined {
  const n = file.holdings.length;
  if (n <= MAX_HOLDINGS) return undefined;
  return `This file has ${n.toLocaleString('en-US')} ${counted}, and at most ${MAX_HOLDINGS} can be imported at once. Split it into smaller files.`;
}

function isCash(cell: string, market: Market, price: number | undefined): boolean {
  if (/^cash\b/i.test(cell)) return price === undefined || cell.length > 4;
  if (/^(?:USD|INR|US DOLLARS?)$/i.test(cell)) return true;
  return market === 'US' ? isMoneyMarketFund(cell) : market === 'CRYPTO' && /^(?:USDC|USDT|DAI|PYUSD|GUSD)$/i.test(cell);
}

const NUMERIC_DAY = /^(\d{1,2})[-/.](\d{1,2})[-/.](?:\d{4}|\d{2})\b/;

/** Whether 02/03/2025 is the 2nd of March. A day above 12 anywhere in the column tells; if there is none, the market does. */
function isDayFirst(rows: readonly string[][], mapping: ColumnMapping): boolean {
  if (mapping.date === undefined) return false;
  let dayFirst = false;
  for (const row of rows) {
    const m = NUMERIC_DAY.exec(cellAt(row, mapping.date));
    if (!m) continue;
    if (Number(m[2]) > 12) return false;
    if (Number(m[1]) > 12) dayFirst = true;
  }
  return dayFirst || nativeCurrency(mapping.market) === 'INR';
}
