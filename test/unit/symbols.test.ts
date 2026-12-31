import * as assert from 'assert';
import { finnhubSupports, finnhubSymbol, nativeCurrency, normalizeSymbol, symbolKey, validateSymbol, yahooSymbol } from '../../src/symbols';
import { COINS } from '../../src/types';

describe('Yahoo symbols of coins', () => {
  it('uses the number Yahoo adds to tickers that are no or another coin there', () => {
    for (const [coin, raw] of [['ARB', 'ARB11841-USD'], ['arb-usd', 'ARB11841-USD'], ['TON', 'TON11419-USD'], ['MNT', 'MNT27075-USD'], ['JUP', 'JUP29210-USD'], ['STRK', 'STRK22691-USD'], ['BAN', 'BAN33881-USD'], ['BR', 'BR36063-USD'], ['L3', 'L332470-USD'], ['USD1', 'USD136148-USD']]) {
      assert.strictEqual(yahooSymbol(coin, 'CRYPTO'), raw);
    }
  });

  it('leaves other coins, numbers typed by hand and other markets alone', () => {
    for (const coin of [...COINS.map((c) => c.name), 'DOGE', 'ARB11841']) assert.strictEqual(yahooSymbol(coin, 'CRYPTO'), `${coin}-USD`);
    for (const c of COINS) assert.strictEqual(yahooSymbol(c.name, 'CRYPTO'), c.symbol, 'the watch-list and a holding share a symbol');
    assert.strictEqual(yahooSymbol('META', 'US'), 'META');
    assert.strictEqual(yahooSymbol('UNI', 'US'), 'UNI');
  });

  it('keeps the ticker as the stored identity', () => {
    assert.strictEqual(symbolKey({ symbol: 'ARB', market: 'CRYPTO' }), 'CRYPTO:ARB');
    assert.strictEqual(finnhubSymbol('ARB', 'CRYPTO'), 'BINANCE:ARBUSDT');
  });
});

describe('symbol mapping', () => {
  it('maps to Yahoo symbols per market', () => {
    assert.strictEqual(yahooSymbol('reliance', 'NSE'), 'RELIANCE.NS');
    assert.strictEqual(yahooSymbol('RELIANCE', 'BSE'), 'RELIANCE.BO');
    assert.strictEqual(yahooSymbol('AAPL', 'US'), 'AAPL');
    assert.strictEqual(yahooSymbol('BRK.B', 'US'), 'BRK-B');
    assert.strictEqual(yahooSymbol('BTC', 'CRYPTO'), 'BTC-USD');
  });

  it('maps to Finnhub symbols, undefined for Indian markets', () => {
    assert.strictEqual(finnhubSymbol('aapl', 'US'), 'AAPL');
    assert.strictEqual(finnhubSymbol('BTC', 'CRYPTO'), 'BINANCE:BTCUSDT');
    assert.strictEqual(finnhubSymbol('RELIANCE', 'NSE'), undefined);
    assert.strictEqual(finnhubSymbol('RELIANCE', 'BSE'), undefined);
    assert.strictEqual(finnhubSupports('NSE'), false);
    assert.strictEqual(finnhubSupports('US'), true);
    assert.strictEqual(finnhubSupports('CRYPTO'), true);
  });

  it('normalizes suffixes the user may type', () => {
    assert.strictEqual(normalizeSymbol(' reliance.ns ', 'NSE'), 'RELIANCE');
    assert.strictEqual(normalizeSymbol('RELIANCE.BO', 'BSE'), 'RELIANCE');
    assert.strictEqual(normalizeSymbol('btc-usd', 'CRYPTO'), 'BTC');
    assert.strictEqual(yahooSymbol('M&M', 'NSE'), 'M&M.NS');
  });

  it('derives native currency', () => {
    assert.strictEqual(nativeCurrency('NSE'), 'INR');
    assert.strictEqual(nativeCurrency('BSE'), 'INR');
    assert.strictEqual(nativeCurrency('US'), 'USD');
    assert.strictEqual(nativeCurrency('CRYPTO'), 'USD');
  });

  it('validates symbols', () => {
    assert.strictEqual(validateSymbol('AAPL', 'US'), undefined);
    assert.strictEqual(validateSymbol('BAJAJ-AUTO', 'NSE'), undefined);
    assert.strictEqual(validateSymbol('M&M', 'NSE'), undefined);
    assert.ok(validateSymbol('   ', 'US'));
    assert.ok(validateSymbol('A B', 'US'));
    assert.ok(validateSymbol('^NSEI', 'US'));
    assert.ok(validateSymbol('A'.repeat(30), 'US'));
  });
});
