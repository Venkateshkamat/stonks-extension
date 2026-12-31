/**
 * Live smoke test against real Yahoo Finance (no Finnhub key). Not part of `npm test`.
 * Run with: npm run test:live
 */
import { MarketDataService } from '../../src/market/marketData';
import { resolveHoldings } from '../../src/import/resolve';
import { Market, SymbolRef } from '../../src/types';

/** What an import should make of rows as broker files write them: [symbol, market, ISIN, name, expected]. "?" marks a name that does not fit. */
const IMPORTS: ReadonlyArray<readonly [string, Market, string, string, string]> = [
  ['BRK/B', 'US', '', 'BERKSHIRE HATHAWAY INC DEL CL B NEW', 'found US:BRK.B'],
  ['BRKB', 'US', '', '', 'found US:BRK.B'],
  ['FXAIX', 'US', '', 'FIDELITY 500 INDEX FUND', 'found US:FXAIX'],
  ['FB', 'US', '', 'META PLATFORMS INC CLASS A', 'found US:FB ?'],
  ['BAJAJ-AUTO', 'NSE', '', 'BAJAJ AUTO LTD', 'found NSE:BAJAJ-AUTO'],
  ['M&M', 'NSE', '', 'M&M', 'found NSE:M&M'],
  ['TATASTEEL-BE', 'NSE', '', 'TATA STEEL LTD', 'found NSE:TATASTEEL'],
  // The same letters on NSE are Zeal Global Services and Focus Lighting.
  ['ZEAL', 'NSE', 'INE819S01025', 'ZEAL AQUA LIMITED', 'found BSE:ZEAL'],
  ['', 'NSE', 'INE0DXR01010', 'FOCUS BUSINESS SOLUTION LTD', 'found BSE:FOCUS'],
  ['ZEAL', 'NSE', '', 'ZEAL AQUA LIMITED', 'found NSE:ZEAL ?'],
  ['TATAMOTORS', 'NSE', 'INE155A01022', 'TATA MOTORS LTD', 'found BSE:TMPV'],
  ['', 'US', 'US0846707026', '', 'found US:BRK.B'],
  ['500325', 'BSE', 'INE002A01018', 'RELIANCE INDUSTRIES LTD', 'found NSE:RELIANCE'],
  ['SGBFEB32IV-GB', 'NSE', 'IN0020230184', '', 'missing NSE:SGBFEB32IV-GB'],
  ['ARB', 'CRYPTO', '', 'Arbitrum', 'found CRYPTO:ARB'],
  ['TON-USD', 'CRYPTO', '', 'Toncoin', 'found CRYPTO:TON'],
  ['ZZZQX', 'US', '', '', 'missing US:ZZZQX'],
];

async function main(): Promise<void> {
  const svc = new MarketDataService({ fetch: (u, i) => fetch(u, i), getFinnhubKey: () => undefined });
  const refs: SymbolRef[] = [
    { symbol: 'AAPL', market: 'US' },
    { symbol: 'RELIANCE', market: 'NSE' },
    { symbol: 'RELIANCE', market: 'BSE' },
    { symbol: 'BTC', market: 'CRYPTO' },
  ];
  let failures = 0;
  const check = (ok: boolean, msg: string) => {
    if (!ok) {
      failures++;
      console.error('  FAIL:', msg);
    }
  };
  for (const ref of refs) {
    try {
      const q = await svc.getQuote(ref);
      console.log(
        `${ref.market}:${ref.symbol} ${q.currency} price=${q.price} prev=${q.prevClose.toFixed(2)} ` +
          `day=${q.changePercent.toFixed(2)}% src=${q.source} t=${new Date(q.time).toISOString()}`,
      );
      check(q.price > 0 && q.prevClose > 0 && Math.abs(q.changePercent) < 25, `${ref.symbol} sane numbers`);
      const h = await svc.getHistory(ref);
      console.log(`  history: ${h.length} days, ${h[0]?.date} .. ${h[h.length - 1]?.date}, last close=${h[h.length - 1]?.close}`);
      check(h.length >= 15, `${ref.symbol} history length`);
      const i = await svc.getIntraday(ref);
      console.log(`  intraday: ${i.length} bars, ${new Date(i[0]?.t).toISOString()} .. ${new Date(i[i.length - 1]?.t).toISOString()}`);
      check(i.length >= 20, `${ref.symbol} intraday length`);
    } catch (e) {
      failures++;
      console.error(`${ref.market}:${ref.symbol} ERROR`, e instanceof Error ? e.message : e);
    }
  }
  try {
    const fx = await svc.getFxRate();
    console.log(`USDINR rate=${fx.rate} stale=${fx.stale}`);
    check(fx.rate > 50 && fx.rate < 200, 'fx sane');
    const fi = await svc.getFxIntraday();
    console.log(`USDINR intraday: ${fi.length} points (nulls skipped)`);
    check(fi.length >= 20, 'fx intraday length');
  } catch (e) {
    failures++;
    console.error('FX ERROR', e);
  }
  for (const r of await svc.getIndexQuotes()) {
    if (r.quote) console.log(`${r.index.region} ${r.index.name}: ${r.quote.price} (${r.quote.change.toFixed(2)}, ${r.quote.changePercent.toFixed(2)}%)`);
    else {
      failures++;
      console.error(`${r.index.name} ERROR ${r.error}`);
    }
  }
  try {
    // One request at a time with a pause in between, to be polite to Yahoo.
    let turn: Promise<unknown> = Promise.resolve();
    const spaced = <T>(load: () => Promise<T>): Promise<T> => {
      const p = turn.then(() => new Promise((r) => setTimeout(r, 700))).then(load);
      turn = p.catch(() => undefined);
      return p;
    };
    const rows = await resolveHoldings(
      IMPORTS.map(([symbol, market, isin, name]) => ({ symbol, market, isin, name, quantity: 1, buyPrice: 1 })),
      { quote: (ref) => spaced(() => svc.checkQuote(ref)), findIsin: (isin) => spaced(() => svc.findIsin(isin)) },
    );
    rows.forEach((r, i) => {
      const [symbol, market, isin, name, expected] = IMPORTS[i];
      const got = `${r.check} ${r.market}:${r.symbol}${r.nameDiffers ? ' ?' : ''}`;
      console.log(`import ${market}:${symbol || '-'} ${isin} ${name && `"${name}"`} -> ${got} ${r.foundName ?? r.problem ?? ''}${r.priceDay ? ` (price of ${r.priceDay})` : ''}`);
      check(got === expected, `import of ${symbol || isin}: expected ${expected}`);
    });
  } catch (e) {
    failures++;
    console.error('IMPORT ERROR', e);
  }
  console.log(failures ? `\n${failures} failure(s)` : '\nLive smoke test OK');
  process.exit(failures ? 1 : 0);
}

void main();
