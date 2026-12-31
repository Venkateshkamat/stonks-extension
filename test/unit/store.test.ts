import * as assert from 'assert';
import { HOLDINGS_KEY, HoldingsStore, isImportable, isValidHolding, KeyValueStore, NewHolding } from '../../src/portfolio/store';
import { setup } from '../controllerSetup';
import { validateBuyDate, validateBuyPrice, validateQuantity } from '../../src/validation';
import { settle } from '../visualsHelpers';
import type { PortfolioSnapshot } from '../../src/portfolio/controller';

class MemStore implements KeyValueStore {
  data = new Map<string, unknown>();
  writes = 0;
  get<T>(k: string, d: T): T {
    return (this.data.has(k) ? this.data.get(k) : d) as T;
  }
  async update(k: string, v: unknown): Promise<void> {
    this.writes++;
    this.data.set(k, JSON.parse(JSON.stringify(v)));
  }
}

describe('HoldingsStore', () => {
  it('adds with generated id and normalized symbol, and fires onDidChange', async () => {
    const s = new HoldingsStore(new MemStore());
    let n = 0;
    s.onDidChange(() => n++);
    const h = await s.add({ symbol: 'reliance.ns', market: 'NSE', quantity: 5, buyPrice: 2500, buyDate: '' });
    assert.strictEqual(h.symbol, 'RELIANCE');
    assert.ok(h.id.length > 10);
    assert.ok(!('buyDate' in h), 'empty buy date is dropped');
    assert.strictEqual(s.list().length, 1);
    assert.strictEqual(n, 1);
  });

  it('persists under stonks.holdings and survives a new store instance', async () => {
    const mem = new MemStore();
    await new HoldingsStore(mem).add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 1 });
    assert.ok(mem.data.has(HOLDINGS_KEY));
    assert.strictEqual(new HoldingsStore(mem).list()[0].symbol, 'AAPL');
  });

  it('updates quantity, price and date (and clears the date)', async () => {
    const s = new HoldingsStore(new MemStore());
    const h = await s.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100, buyDate: '2026-01-01' });
    const u = await s.update(h.id, { quantity: 3, buyPrice: 90, buyDate: undefined });
    assert.strictEqual(u?.quantity, 3);
    assert.strictEqual(u?.buyPrice, 90);
    assert.ok(!('buyDate' in (u as object)));
    assert.strictEqual(s.get(h.id)?.symbol, 'AAPL');
    assert.strictEqual(await s.update('nope', { quantity: 1 }), undefined);
  });

  it('removes holdings', async () => {
    const s = new HoldingsStore(new MemStore());
    const a = await s.add({ symbol: 'A', market: 'US', quantity: 1, buyPrice: 1 });
    const b = await s.add({ symbol: 'B', market: 'US', quantity: 1, buyPrice: 1 });
    assert.strictEqual(await s.remove(a.id), true);
    assert.strictEqual(await s.remove(a.id), false);
    assert.deepStrictEqual(s.list().map((h) => h.id), [b.id]);
  });

  it('ignores corrupted stored entries', () => {
    const mem = new MemStore();
    mem.data.set(HOLDINGS_KEY, [{ id: 'x', symbol: 'A', market: 'US', quantity: 1, buyPrice: 1 }, { id: 'y', symbol: 'B', market: 'MARS', quantity: 1, buyPrice: 1 }, null, { id: 'z', symbol: 'C', market: 'US', quantity: -1, buyPrice: 1 }]);
    assert.deepStrictEqual(new HoldingsStore(mem).list().map((h) => h.id), ['x']);
    mem.data.set(HOLDINGS_KEY, 'garbage');
    assert.deepStrictEqual(new HoldingsStore(mem).list(), []);
    assert.strictEqual(isValidHolding(undefined), false);
  });
});

describe('HoldingsStore: imported holdings', () => {
  const item = (symbol: string, account?: string, over: Partial<NewHolding> = {}): NewHolding => ({
    symbol,
    market: 'US',
    quantity: 2,
    buyPrice: 50,
    source: { broker: 'ignored', ...(account ? { account } : {}) },
    ...over,
  });

  /** Hand-typed TCS, two Fidelity rows around a Schwab one, hand-typed INFY. */
  async function filled() {
    const mem = new MemStore();
    const s = new HoldingsStore(mem);
    await s.add({ symbol: 'TCS', market: 'NSE', quantity: 1, buyPrice: 3000 });
    await s.applyImport('add', 'Fidelity', [item('AAPL')]);
    await s.applyImport('add', 'Schwab', [item('MSFT')]);
    await s.applyImport('add', 'Fidelity', [item('NVDA')]);
    await s.add({ symbol: 'INFY', market: 'NSE', quantity: 1, buyPrice: 1500 });
    let events = 0;
    s.onDidChange(() => events++);
    mem.writes = 0;
    return { mem, s, events: () => events };
  }
  const symbols = (s: HoldingsStore) => s.list().map((h) => h.symbol);

  it('replaces only this broker\'s holdings, whatever the case and outer spaces, in one save and one change event', async () => {
    const { mem, s, events } = await filled();
    const before = s.list();
    assert.deepStrictEqual(s.importCounts('  FIDELITY '), { broker: 2, all: 5 });
    const out = await s.applyImport('replace-broker', ' fidelity ', [item(' goog ', 'ROTH IRA'), item('AMZN')]);
    assert.strictEqual(mem.writes, 1);
    assert.strictEqual(events(), 1);
    assert.deepStrictEqual([out.added, out.removed], [2, 2]);
    assert.deepStrictEqual(symbols(s), ['TCS', 'GOOG', 'AMZN', 'MSFT', 'INFY'], 'the new ones take the place of the first one removed');
    assert.deepStrictEqual(out.before, before);
    assert.deepStrictEqual(out.after, s.list());
    const kept = (list: typeof before) => list.filter((h) => ['TCS', 'MSFT', 'INFY'].includes(h.symbol));
    assert.deepStrictEqual(kept(s.list()), kept(before), 'the others are untouched, ids included');
    assert.deepStrictEqual(s.list()[1].source, { broker: 'fidelity', account: 'ROTH IRA' });
    assert.deepStrictEqual(s.list()[2].source, { broker: 'fidelity' });
    assert.strictEqual(new Set(s.list().map((h) => h.id)).size, 5);
  });

  it('replaces everything, or adds at the end', async () => {
    const { s, events } = await filled();
    const add = await s.applyImport('add', 'Fidelity', [item('AAPL')]);
    assert.deepStrictEqual([add.added, add.removed], [1, 0]);
    assert.deepStrictEqual(symbols(s), ['TCS', 'AAPL', 'MSFT', 'NVDA', 'INFY', 'AAPL']);
    const all = await s.applyImport('replace-all', 'Fidelity', [item('GOOG')]);
    assert.deepStrictEqual([all.added, all.removed], [1, 6]);
    assert.deepStrictEqual(symbols(s), ['GOOG']);
    assert.strictEqual(events(), 2);
  });

  it('adds at the end when the broker has nothing to replace', async () => {
    const { s } = await filled();
    const out = await s.applyImport('replace-broker', 'Robinhood', [item('GOOG')]);
    assert.strictEqual(out.removed, 0);
    assert.deepStrictEqual(symbols(s), ['TCS', 'AAPL', 'MSFT', 'NVDA', 'INFY', 'GOOG']);
  });

  it('keeps the same symbol once per account', async () => {
    const s = new HoldingsStore(new MemStore());
    await s.applyImport('add', 'Fidelity', [item('AAPL', 'Individual'), item('AAPL', 'ROTH IRA')]);
    assert.deepStrictEqual(s.list().map((h) => [h.symbol, h.source?.account]), [['AAPL', 'Individual'], ['AAPL', 'ROTH IRA']]);
    assert.notStrictEqual(s.list()[0].id, s.list()[1].id);
  });

  it('writes nothing at all when one item is not valid, and does not repeat what the file said', async () => {
    const { mem, s, events } = await filled();
    const before = s.list();
    const bad: NewHolding[] = [
      item('AAPL', undefined, { quantity: 0 }),
      item('AAPL', undefined, { quantity: Infinity }),
      item('AAPL', undefined, { buyPrice: NaN }),
      item('AAPL', undefined, { market: 'MARS' as never }),
      item('AAPL', undefined, { buyDate: '2026-02-30' }),
      item('AAPL', undefined, { quantity: 1.1e12 }),
      item('AAPL', undefined, { buyPrice: 1.1e12 }),
      item('AAPL', undefined, { buyDate: '2999-01-01' }),
      item('AAPL', undefined, { buyDate: '1969-12-31' }),
      item('  '),
      item('Jane Example 123456789'),
    ];
    for (const b of bad) {
      assert.strictEqual(isImportable(b), false);
      await assert.rejects(s.applyImport('replace-all', 'Fidelity', [item('GOOG'), b]), (e: Error) => {
        assert.strictEqual(e.message, 'Nothing was imported: holding 2 of 2 is not valid.');
        return true;
      });
    }
    await assert.rejects(s.applyImport('replace-all', '  ', [item('GOOG')]), /broker has no name/);
    assert.deepStrictEqual([mem.writes, events()], [0, 0]);
    assert.deepStrictEqual(s.list(), before);
  });

  it('never empties the portfolio by importing nothing', async () => {
    const { mem, s } = await filled();
    for (const mode of ['replace-all', 'replace-broker', 'add'] as const) await assert.rejects(s.applyImport(mode, 'Fidelity', []), /no holdings to import/);
    assert.strictEqual(mem.writes, 0);
    assert.strictEqual(s.list().length, 5);
  });

  it('stores only the fields of a holding, with long broker and account names cut', async () => {
    const mem = new MemStore();
    const s = new HoldingsStore(mem);
    const extra = { ...item('AAPL', 'A'.repeat(80), { buyDate: '' }), name: 'Apple Inc', isin: 'US0378331005' };
    await s.applyImport('add', 'B'.repeat(39) + '\u{1f600}', [extra]);
    const [stored] = mem.data.get(HOLDINGS_KEY) as Array<Record<string, unknown>>;
    assert.deepStrictEqual(Object.keys(stored).sort(), ['buyPrice', 'id', 'market', 'quantity', 'source', 'symbol']);
    assert.deepStrictEqual(stored.source, { broker: 'B'.repeat(39), account: 'A'.repeat(60) }, 'no half character at the cut');
    assert.deepStrictEqual(s.list()[0].source, stored.source, 'what was written is read back');
    assert.strictEqual(s.importCounts('B'.repeat(39) + '\u{1f600}').broker, 1, 'the uncut name still finds them');
  });

  it('undoes an import in one save, back to the same ids and order', async () => {
    const { mem, s, events } = await filled();
    const before = s.list();
    const out = await s.applyImport('replace-all', 'Fidelity', [item('GOOG')]);
    assert.strictEqual(await s.undoImport(out), true);
    assert.deepStrictEqual(s.list(), before);
    assert.deepStrictEqual([mem.writes, events()], [2, 2]);
    assert.strictEqual(await s.undoImport(out), false, 'only once');
  });

  it('undoes after the list came back from sync with its keys in another order', async () => {
    const { mem, s } = await filled();
    const out = await s.applyImport('add', 'Fidelity', [item('GOOG', 'ROTH IRA')]);
    mem.data.set(HOLDINGS_KEY, s.list().map((h) => Object.fromEntries(Object.entries(h).reverse())));
    assert.strictEqual(await new HoldingsStore(mem).undoImport(out), true);
  });

  it('refuses to undo once anything else changed, and leaves that change alone', async () => {
    for (const change of [
      (s: HoldingsStore) => s.add({ symbol: 'WIPRO', market: 'NSE', quantity: 1, buyPrice: 1 }),
      (s: HoldingsStore) => s.update(s.list()[0].id, { quantity: 9 }),
      (s: HoldingsStore) => s.remove(s.list()[0].id),
    ]) {
      const { mem, s, events } = await filled();
      const out = await s.applyImport('replace-broker', 'Fidelity', [item('GOOG')]);
      await change(s);
      const now = s.list();
      const [writes, fired] = [mem.writes, events()];
      assert.strictEqual(await s.undoImport(out), false);
      assert.deepStrictEqual(s.list(), now);
      assert.deepStrictEqual([mem.writes, events()], [writes, fired]);
    }
  });

  it('editing an imported holding keeps its source; a hand-typed one has none', async () => {
    const s = new HoldingsStore(new MemStore());
    await s.applyImport('add', 'Fidelity', [item('AAPL', 'ROTH IRA')]);
    const edited = await s.update(s.list()[0].id, { quantity: 7, buyDate: '2026-01-02' });
    assert.deepStrictEqual(edited?.source, { broker: 'Fidelity', account: 'ROTH IRA' });
    assert.deepStrictEqual(s.list()[0], edited);
    const typed = await s.add({ symbol: 'TCS', market: 'NSE', quantity: 1, buyPrice: 1, source: undefined });
    assert.ok(!('source' in typed) && !('source' in s.list()[1]));
  });

  it('reads old data as it is, and keeps a holding whose source is malformed', () => {
    const mem = new MemStore();
    const h = { id: 'x', symbol: 'A', market: 'US', quantity: 1, buyPrice: 1, buyDate: '2026-01-05' };
    mem.data.set(HOLDINGS_KEY, [h]);
    const s = new HoldingsStore(mem);
    assert.deepStrictEqual(s.list(), [h]);
    for (const source of [null, 'Fidelity', 7, [], {}, { broker: '' }, { broker: '  ' }, { broker: 5 }, { broker: 'x'.repeat(41) }, { account: 'ROTH IRA' }]) {
      mem.data.set(HOLDINGS_KEY, [{ ...h, source }]);
      assert.deepStrictEqual(s.list(), [h], JSON.stringify(source));
      assert.strictEqual(s.importCounts('Fidelity').broker, 0, 'and it counts as hand-typed');
    }
    for (const account of ['', ' ', null, 5, {}, 'x'.repeat(61)]) {
      mem.data.set(HOLDINGS_KEY, [{ ...h, source: { broker: 'Fidelity', account } }]);
      assert.deepStrictEqual(s.list(), [{ ...h, source: { broker: 'Fidelity' } }], 'only the account is lost');
      assert.strictEqual(s.importCounts('Fidelity').broker, 1);
    }
  });

  it('hands out copies: changing one does not change what is stored', async () => {
    const s = new HoldingsStore({ ...keepsReferences() });
    await s.applyImport('add', 'Fidelity', [item('AAPL', 'ROTH IRA')]);
    s.list()[0].source!.broker = 'Other';
    assert.strictEqual(s.list()[0].source!.broker, 'Fidelity');
  });

  it('drops unusable stored entries with the next save, like any other edit', async () => {
    const { mem } = await filled();
    const s = new HoldingsStore(mem);
    mem.data.set(HOLDINGS_KEY, [...(mem.data.get(HOLDINGS_KEY) as unknown[]), { id: 'bad', symbol: 'Z', market: 'MARS' }]);
    const out = await s.applyImport('add', 'Fidelity', [item('GOOG')]);
    assert.deepStrictEqual([out.before.length, out.after.length, (mem.data.get(HOLDINGS_KEY) as unknown[]).length], [5, 6, 6]);
    assert.strictEqual(await s.undoImport(out), true);
  });

  it('takes exactly what the dialogs for a hand-typed holding take', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const n of [1e12, 1.1e12, 0.0001, 0, -1]) {
      assert.strictEqual(isImportable(item('AAPL', undefined, { quantity: n })), validateQuantity(String(n)) === undefined, `quantity ${n}`);
      assert.strictEqual(isImportable(item('AAPL', undefined, { buyPrice: n })), validateBuyPrice(String(n)) === undefined, `price ${n}`);
    }
    for (const buyDate of [undefined, '', today, '1970-01-01', '1969-12-31', '2999-01-01', '2026-02-30', '01/02/2026']) {
      assert.strictEqual(isImportable(item('AAPL', undefined, { buyDate })), validateBuyDate(buyDate ?? '') === undefined, `date ${buyDate}`);
    }
    assert.ok(isImportable(item('SHIB', undefined, { market: 'CRYPTO', buyPrice: 1e-7 })), 'a tiny number, whatever way it is written');
    assert.ok(!isImportable(item('')), 'no symbol yet');
  });

  it('knows a broker by its name whatever the spacing and accent form, and keeps names on one line', async () => {
    const s = new HoldingsStore(new MemStore());
    await s.applyImport('add', 'Cr\u00e9dit\u00a0 Example', [item('AAPL', ' Roth\r\nIRA\t\u0000 5678 ')]);
    assert.deepStrictEqual(s.list()[0].source, { broker: 'Cr\u00e9dit Example', account: 'Roth IRA 5678' });
    assert.strictEqual(s.importCounts('cre\u0301dit  example').broker, 1);
    const out = await s.applyImport('replace-broker', 'CRE\u0301DIT EXAMPLE', [item('MSFT')]);
    assert.strictEqual(out.removed, 1);
  });

  it('a broker name with a space where it is cut is stored, found and undone', async () => {
    const mem = new MemStore();
    const s = new HoldingsStore(mem);
    const name = `${'B'.repeat(39)} Securities`;
    const first = await s.applyImport('add', name, [item('AAPL')]);
    assert.strictEqual(first.after[0].source?.broker, 'B'.repeat(39));
    assert.strictEqual((await s.applyImport('replace-broker', name, [item('MSFT')])).removed, 1);
    const last = await s.applyImport('replace-broker', name, [item('GOOG')]);
    assert.strictEqual(await new HoldingsStore(mem).undoImport(last), true, 'also as read back from the storage');
    assert.deepStrictEqual(new HoldingsStore(mem).list().map((h) => h.symbol), ['MSFT']);
  });

  for (const kept of [true, false]) {
    it(`a write that fails is reported, and what is shown matches the storage (which ${kept ? 'took' : 'did not take'} the value)`, async () => {
      const mem = new MemStore();
      const s = new HoldingsStore(mem);
      await s.add({ symbol: 'TCS', market: 'NSE', quantity: 1, buyPrice: 1 });
      const write = mem.update.bind(mem);
      mem.update = async (k, v) => {
        if (kept) await write(k, v);
        throw new Error('disk full');
      };
      const shown: string[][] = [];
      s.onDidChange(() => shown.push(symbols(s)));
      await assert.rejects(s.applyImport('replace-all', 'Fidelity', [item('GOOG')]), /disk full/);
      assert.deepStrictEqual(shown, [[kept ? 'GOOG' : 'TCS']]);
      assert.deepStrictEqual(symbols(s), shown[0]);
    });
  }

  it('an echo of an earlier write does not lose the last one, and changes made elsewhere still arrive', async () => {
    let now = 1_000_000;
    performance.now = () => now;
    try {
      const mem = new MemStore();
      const s = new HoldingsStore(mem);
      await s.add({ symbol: 'TCS', market: 'NSE', quantity: 1, buyPrice: 1 });
      const old = mem.data.get(HOLDINGS_KEY);
      await s.applyImport('add', 'Fidelity', [item('GOOG')]);
      const written = mem.data.get(HOLDINGS_KEY);
      mem.data.set(HOLDINGS_KEY, old);
      assert.deepStrictEqual(symbols(s), ['TCS', 'GOOG']);
      await s.add({ symbol: 'INFY', market: 'NSE', quantity: 1, buyPrice: 1 });
      assert.deepStrictEqual(symbols(new HoldingsStore(mem)), ['TCS', 'GOOG', 'INFY']);

      now += 500;
      mem.data.set(HOLDINGS_KEY, written); // another window removed INFY
      assert.deepStrictEqual(symbols(s), ['TCS', 'GOOG']);
    } finally {
      delete (performance as { now?: unknown }).now; // the real one is on the prototype
    }
  });

  /** Storage that shows a write only once it is done; each write waits for its finish(). */
  function slowStorage() {
    let value: unknown;
    const writes: Array<(error?: Error) => void> = [];
    const storage: KeyValueStore = {
      get: <T>(_k: string, d: T) => (value ?? d) as T,
      update: (_k, v) => new Promise<void>((resolve, reject) => writes.push((error) => (error ? reject(error) : ((value = v), resolve())))),
    };
    return { storage, finish: (i: number, error?: Error) => writes[i](error) };
  }

  it('two imports started right after each other both count, although the storage shows writes late', async () => {
    const { storage, finish } = slowStorage();
    const s = new HoldingsStore(storage);
    const first = s.applyImport('add', 'Fidelity', [item('AAPL')]);
    const second = s.applyImport('add', 'Schwab', [item('MSFT')]);
    finish(0);
    finish(1);
    await Promise.all([first, second]);
    assert.deepStrictEqual(symbols(s), ['AAPL', 'MSFT']);
    assert.deepStrictEqual(symbols(new HoldingsStore(storage)), ['AAPL', 'MSFT']);
  });

  it('an older write that fails does not hide a newer one that is still running', async () => {
    const { storage, finish } = slowStorage();
    const s = new HoldingsStore(storage);
    const first = s.applyImport('add', 'Fidelity', [item('AAPL')]);
    const second = s.applyImport('replace-all', 'Schwab', [item('MSFT')]);
    finish(0, new Error('disk full'));
    await assert.rejects(first, /disk full/);
    assert.deepStrictEqual(symbols(s), ['MSFT']);
    finish(1);
    await second;
    assert.deepStrictEqual(symbols(s), ['MSFT']);
  });

  it('drops invisible characters from names, but keeps the joiners that scripts and emoji need', async () => {
    const s = new HoldingsStore(new MemStore());
    const joined = '\u0915\u094d\u200d\u0937 \u0646\u200c\u0647 \u{1f468}\u200d\u{1f469}';
    await s.applyImport('add', '\u202eFide\u200blity\u202c', [item('AAPL', `\u2067${joined}\u2069\u200f`)]);
    assert.deepStrictEqual(s.list()[0].source, { broker: 'Fidelity', account: joined });
    assert.strictEqual(s.importCounts('Fidelity').broker, 1);
  });

  describe('in the controller', () => {
    const typed = (symbol: string, market: 'NSE' | 'US', id: string) => ({ id, symbol, market, quantity: 1, buyPrice: 100 });

    it('a bulk change is one new snapshot, and no request when every symbol already has a quote', async () => {
      const gone = Array.from({ length: 20 }, (_, i) => ({ ...typed('AAPL', 'US', `f${i}`), source: { broker: 'Fidelity', account: `Account ${i}` } }));
      const { store, controller, fetch, pins } = setup({ holdings: [typed('RELIANCE', 'NSE', 'r'), ...gone] });
      try {
        await pins.add({ kind: 'holding', market: 'US', symbol: 'AAPL' });
        await controller.refresh('manual');
        await settle();
        const calls = fetch.calls.length;
        const seen: PortfolioSnapshot[] = [];
        controller.onDidUpdate((s) => seen.push(s));
        await store.applyImport('replace-broker', 'Fidelity', [item('AAPL', 'ROTH IRA')]);
        await settle();
        assert.strictEqual(seen.length, 1);
        assert.strictEqual(fetch.calls.length, calls);
        assert.deepStrictEqual(seen[0].holdings.map((r) => [r.holding.symbol, !!r.quote]), [['RELIANCE', true], ['AAPL', true]]);

        const out = await store.applyImport('replace-all', 'Zerodha', [item('RELIANCE', undefined, { market: 'NSE' })]);
        await settle();
        assert.strictEqual(seen.length, 2);
        assert.strictEqual(fetch.calls.length, calls, 'nothing is asked for the removed ones');
        assert.deepStrictEqual(seen[1].pins, [], 'the pin of a removed holding is not shown');
        await store.undoImport(out);
        await settle();
        assert.strictEqual(seen.length, 3);
        assert.deepStrictEqual(seen[2].pins.map((p) => p.label), ['AAPL'], 'and is back with the holding');
      } finally {
        controller.dispose();
      }
    });

    it('new symbols are asked for once each, however many accounts hold them', async () => {
      const { store, controller, fetch } = setup({ holdings: [typed('RELIANCE', 'NSE', 'r')], settings: { baseCurrency: 'INR' } });
      try {
        await controller.refresh('manual');
        fetch.calls.length = 0;
        await store.applyImport('replace-all', 'Fidelity', [item('AAPL', 'Individual'), item('AAPL', 'ROTH IRA')]);
        await settle();
        assert.strictEqual(fetch.calls.filter((c) => c.includes('/chart/AAPL?')).length, 1);
        assert.strictEqual(fetch.calls.filter((c) => c.includes('RELIANCE')).length, 0);
        assert.ok(controller.snapshot.holdings.every((r) => r.quote));
      } finally {
        controller.dispose();
      }
    });
  });
});

/** Storage that hands back the very objects it was given, as VS Code's globalState can. */
function keepsReferences(): KeyValueStore {
  const data = new Map<string, unknown>();
  return { get: <T>(k: string, d: T) => (data.has(k) ? data.get(k) : d) as T, update: async (k, v) => void data.set(k, v) };
}
