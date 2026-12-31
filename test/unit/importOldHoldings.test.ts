/**
 * What the review says about the holdings that are there already, held against what the real HoldingsStore then does.
 * Nothing may be deleted, and nothing doubled, without a sentence on the screen that says so.
 */
import * as assert from 'assert';
import { alsoByHand } from '../../src/import/session';
import { buildImportModel, ImportReviewModel } from '../../src/panel/importModel';
import { ImportMode } from '../../src/import/types';
import { Holding, Market } from '../../src/types';
import { FidelityRow, fidelityFile, held, picked, SessionHarness, sessionHarness } from '../importSetup';
import { settle } from '../visualsHelpers';

const A = '…1111 Individual';
const B = '…2222 ROTH IRA';

/** This broker's earlier holdings. */
const BROKER: Record<string, Holding[]> = {
  'none': [],
  'one account': [held('a1', 'NVDA', 'Fidelity', A), held('a2', 'KO', 'Fidelity', A)],
  'two accounts': [held('a1', 'NVDA', 'Fidelity', A), held('a2', 'KO', 'Fidelity', A), held('b1', 'MSFT', 'Fidelity', B), held('b2', 'T', 'Fidelity', B)],
  'no account name': [held('u1', 'NVDA', 'Fidelity'), held('u2', 'KO', 'Fidelity')],
  'mixed': [held('a1', 'NVDA', 'Fidelity', A), held('a2', 'KO', 'Fidelity', A), held('u1', 'MSFT', 'Fidelity'), held('u2', 'T', 'Fidelity')],
};
const BY_HAND = [held('h1', 'AAPL'), held('h2', 'IBM')];
const OTHER_BROKER = [held('s1', 'MSFT', 'Schwab'), held('s2', 'COST', 'Schwab')];

const row = (account: 'A' | 'B' | 'C' | '', symbol: string): FidelityRow => {
  const [name, number] = { 'A': ['Individual', 'X00001111'], 'B': ['ROTH IRA', 'X00002222'], 'C': ['Joint', 'X00003333'], '': ['', ''] }[account];
  return [name, symbol, 2, 100, '', number];
};
const FILES: Record<string, FidelityRow[]> = {
  'same accounts': [row('A', 'AAPL'), row('A', 'NVDA'), row('B', 'MSFT')],
  'one of them': [row('A', 'AAPL'), row('A', 'NVDA')],
  'another account': [row('C', 'AAPL'), row('C', 'NVDA')],
  'no account': [row('', 'AAPL'), row('', 'NVDA')],
  'some rows without': [row('A', 'AAPL'), row('A', 'NVDA'), row('', 'MSFT')],
};

// ---- the sentences ----

const KEEP = 'To keep them, choose "Keep everything and add these".';
const KEEP_IT = 'To keep it, choose "Keep everything and add these".';
const ALL_HINT = 'Everything you have now is deleted. Afterwards you have only the rows you import.';
const CHOOSE = 'choose "Keep everything and add these".';
/** When keeping everything now would put some of it there twice. */
const AFTER = `import that account's file afterwards and ${CHOOSE}`;
const NOT_AMONG = 'not among the rows you import and will be gone:';
const goneKo = { sentence: `1 of them is ${NOT_AMONG} KO.`, lost: ['KO'] };
const goneKoT = { sentence: `2 of them are ${NOT_AMONG} KO and T.`, lost: ['KO', 'T'] };
/** Holdings in accounts that the file does not seem to have: they are counted, not named. */
const unseen = (sentence: string, accounts: Record<string, number>) => ({ sentence, accounts });
const NOT_SEEN = 'This file does not seem to have that account.';
const unseenA = unseen(`2 of them are in ${A} and will be gone. ${NOT_SEEN} To keep them, ${CHOOSE}`, { [A]: 2 });
const unseenB = unseen(`2 of them are in ${B} and will be gone. ${NOT_SEEN} If you still need them, ${AFTER}`, { [B]: 2 });
const unseenBoth = unseen(`4 of them are in other accounts and will be gone: 2 in ${A} and 2 in ${B}. This file does not seem to have those accounts. To keep them, ${CHOOSE}`, { [A]: 2, [B]: 2 });
// A file that names no account may be of the very same one.
const UNKNOWN = 'This file does not say which account it is from';
const unsaidA = unseen(`2 of them are in ${A}, and this file does not say which account it is from. If it is another one, ${CHOOSE}`, {});
const unsaidBoth = unseen(`4 of them are in different accounts: 2 in ${A} and 2 in ${B}. ${UNKNOWN}, and replacing removes all of them.`, {});
const NO_NAME = '2 of them were imported without an account name.';
const unnamedKo = { sentence: `${NO_NAME} 1 of them is ${NOT_AMONG} KO.`, lost: ['KO'] };
const TWICE = 'You already have AAPL, added by hand. It will be there twice.';

type Cell = { gone?: { sentence: string; lost: string[] }; warning?: ReturnType<typeof unseen> };
const EXPECTED: Record<string, Record<string, Cell>> = {
  'none': { 'same accounts': {}, 'one of them': {}, 'another account': {}, 'no account': {}, 'some rows without': {} },
  'one account': {
    'same accounts': { gone: goneKo },
    'one of them': { gone: goneKo },
    'another account': { warning: unseenA },
    'no account': { warning: unsaidA, gone: goneKo },
    'some rows without': { gone: goneKo },
  },
  'two accounts': {
    'same accounts': { gone: goneKoT },
    'one of them': { warning: unseenB, gone: { sentence: `1 more is ${NOT_AMONG} KO.`, lost: ['KO'] } },
    'another account': { warning: unseenBoth },
    'no account': { warning: unsaidBoth, gone: { sentence: `3 of them are ${NOT_AMONG} KO, MSFT and T.`, lost: ['KO', 'MSFT', 'T'] } },
    'some rows without': { warning: unseenB, gone: { sentence: `1 more is ${NOT_AMONG} KO.`, lost: ['KO'] } },
  },
  'no account name': {
    'same accounts': { gone: unnamedKo },
    'one of them': { gone: unnamedKo },
    'another account': { gone: unnamedKo },
    'no account': { gone: goneKo },
    'some rows without': { gone: unnamedKo },
  },
  'mixed': {
    'same accounts': { gone: { sentence: `${NO_NAME} 2 of your 4 Fidelity holdings are ${NOT_AMONG} KO and T.`, lost: ['KO', 'T'] } },
    'one of them': { gone: { sentence: `${NO_NAME} 3 of your 4 Fidelity holdings are ${NOT_AMONG} KO, MSFT and T.`, lost: ['KO', 'MSFT', 'T'] } },
    'another account': {
      warning: unseen(`2 of them are in ${A} and will be gone. ${NOT_SEEN} If you still need them, ${AFTER}`, { [A]: 2 }),
      gone: { sentence: `2 more are ${NOT_AMONG} MSFT and T. 2 of your 4 Fidelity holdings were imported without an account name.`, lost: ['MSFT', 'T'] },
    },
    'no account': {
      warning: unseen(`2 of them are in ${A}, and this file does not say which account it is from. If it is another one, import the file of ${A} afterwards and ${CHOOSE}`, {}),
      gone: { sentence: `3 of your 4 Fidelity holdings are ${NOT_AMONG} KO, MSFT and T.`, lost: ['KO', 'MSFT', 'T'] },
    },
    'some rows without': { gone: { sentence: `${NO_NAME} 2 of your 4 Fidelity holdings are ${NOT_AMONG} KO and T.`, lost: ['KO', 'T'] } },
  },
};

// ---- the harness ----

const review = (h: SessionHarness): ImportReviewModel => buildImportModel(h.session, { hideAmounts: false }).review!;
const sentences = (h: SessionHarness, mode: ImportMode) => {
  const m = review(h).modes.find((x) => x.value === mode)!;
  return { gone: m.gone || undefined, warning: m.warning, twice: m.twice || undefined };
};
const keyOf = (x: Holding) => `${x.market}:${x.symbol}:${x.source?.account ?? ''}`;

/** What of this broker's `removed` holdings no `added` one stands for; where one side has no account, the stock decides. */
function lostOf(removed: Holding[], added: Holding[]): Holding[] {
  const rows = [...added];
  const stoodFor = new Set<Holding>();
  const account = (x: Holding) => x.source?.account;
  const take = (old: Holding[], fits: (row: Holding, h: Holding) => boolean) => {
    for (const h of old.filter((x) => !stoodFor.has(x))) {
      const i = rows.findIndex((r) => r.symbol === h.symbol && r.market === h.market && fits(r, h));
      if (i < 0) continue;
      rows.splice(i, 1);
      stoodFor.add(h);
    }
  };
  take(removed.filter(account), (r, h) => account(r) === account(h));
  take(removed.filter(account), (r) => !account(r));
  take(removed.filter((x) => !account(x)), () => true);
  return removed.filter((x) => !stoodFor.has(x));
}

async function onReview(holdings: Holding[], rows: FidelityRow[]): Promise<SessionHarness> {
  const h = sessionHarness(holdings);
  await h.choose(fidelityFile(rows));
  assert.strictEqual(h.step(), 'review');
  return h;
}

describe('import: old holdings x file x mode', () => {
  for (const [brokerCase, ofBroker] of Object.entries(BROKER)) {
    for (const byHand of [false, true]) {
      for (const other of [false, true]) {
        const holdings = [...ofBroker, ...(byHand ? BY_HAND : []), ...(other ? OTHER_BROKER : [])];
        const old = `${brokerCase}${byHand ? ', by hand' : ''}${other ? ', another broker' : ''}`;
        for (const [fileCase, rows] of Object.entries(FILES)) {
          const cell = EXPECTED[brokerCase][fileCase];
          const modes: ImportMode[] = holdings.length === 0 ? ['add'] : ofBroker.length === 0 ? ['add', 'replace-all'] : ['replace-broker', 'replace-all', 'add'];
          for (const mode of modes) {
            it(`${old} / ${fileCase} / ${mode}`, async () => {
              const h = await onReview(holdings, rows);
              // "Delete all" needs no list: its label counts everything and its hint says that all of it goes.
              const expected = {
                gone: mode === 'replace-broker' ? cell.gone?.sentence : undefined,
                warning: mode === 'replace-broker' ? cell.warning?.sentence : undefined,
                twice: byHand && mode !== 'replace-all' ? TWICE : undefined,
              };
              if (holdings.length === 0) assert.deepStrictEqual(review(h).modes, []);
              else {
                assert.deepStrictEqual(sentences(h, mode), expected);
                await h.act({ action: 'mode', mode });
              }
              const before = h.store.list();
              const chosen = review(h).modes.find((x) => x.value === mode);
              const button = review(h).button;
              await h.clickImport();
              if (mode === 'replace-all') {
                h.dialogs.questions[0].answer(true);
                await settle();
              }
              const after = h.store.list();
              const removed = before.filter((x) => !after.some((y) => y.id === x.id));
              const added = after.filter((x) => !before.some((y) => y.id === x.id));
              assert.strictEqual(added.length, rows.length);
              const n = removed.length;
              assert.strictEqual(
                button,
                n === 0 ? `Import ${rows.length} holdings` : mode === 'replace-broker' ? `Import ${rows.length} and replace ${n}` : `Import ${rows.length} and delete all ${n}`,
              );

              if (mode === 'replace-all') {
                assert.strictEqual(chosen!.label.startsWith(before.length === 1 ? 'Delete my 1 holding' : `Delete all ${before.length} holdings`), true, chosen!.label);
                assert.deepStrictEqual([chosen!.hints, removed.length], [[ALL_HINT], before.length]);
                return;
              }

              // Every holding of this broker that is gone for good is named by one of the two sentences, and no other is.
              // Those in accounts the file does not seem to have are all announced, by their number.
              const unseenAccounts: Record<string, number> = (mode === 'add' ? undefined : cell.warning?.accounts) ?? {};
              const counted: Record<string, number> = {};
              const rest: Holding[] = [];
              for (const x of removed.filter((r) => r.source?.broker === 'Fidelity')) {
                const account = x.source!.account ?? '';
                if (account in unseenAccounts) counted[account] = (counted[account] ?? 0) + 1;
                else rest.push(x);
              }
              const named = lostOf(rest, added).map((x) => x.symbol);
              assert.deepStrictEqual(counted, unseenAccounts);
              assert.deepStrictEqual(named, (mode === 'add' ? undefined : cell.gone?.lost) ?? []);

              // Whatever was typed by hand and is now there twice was announced.
              const hand = after.filter((x) => !x.source).map((x) => x.symbol);
              const doubled = [...new Set(added.map((x) => x.symbol).filter((s) => hand.includes(s)))];
              assert.deepStrictEqual(doubled, expected.twice ? ['AAPL'] : []);
              assert.ok(removed.every((x) => x.source?.broker === 'Fidelity'), 'what was typed by hand and other brokers stay');
            });
          }
        }
      }
    }
  }
});

describe('import: which account is which', () => {
  const gone = (h: SessionHarness) => sentences(h, 'replace-broker').gone;
  const warning = (h: SessionHarness) => sentences(h, 'replace-broker').warning;
  const of = (id: string, symbol: string, account?: string, market: Market = 'US') => held(id, symbol, 'Fidelity', account, market);
  const unnumbered = (symbol: string, name = 'Individual'): FidelityRow => [name, symbol, 1, 1, '', ''];

  it('matches a file that left the numbers out to the only account with that name', async () => {
    const h = await onReview([of('1', 'NVDA', A), of('2', 'KO', A)], [unnumbered('NVDA')]);
    assert.strictEqual(warning(h), undefined);
    assert.strictEqual(gone(h), '1 of them is not among the rows you import and will be gone: KO.');
  });

  it('matches none when two stored accounts fit', async () => {
    const h = await onReview([of('1', 'NVDA', A), of('2', 'KO', '…2222 Individual')], [unnumbered('NVDA')]);
    assert.strictEqual(warning(h), `2 of them are in other accounts and will be gone: 1 in ${A} and 1 in …2222 Individual. This file does not seem to have those accounts. ${KEEP}`);
  });

  it('matches none when two accounts of the file fit one stored account', async () => {
    const h = await onReview([of('1', 'NVDA', 'Individual')], [row('A', 'NVDA'), ['Individual', 'MSFT', 1, 1, '', 'X00002222']]);
    assert.strictEqual(warning(h), `It is in Individual and will be gone. This file does not seem to have that account. ${KEEP_IT}`);
  });

  it('takes an equal label first', async () => {
    const h = await onReview([of('1', 'NVDA', A), of('2', 'KO', 'Individual')], [row('A', 'NVDA')]);
    assert.strictEqual(warning(h), `1 of them is in Individual and will be gone. This file does not seem to have that account. If you still need it, ${AFTER}`);
    assert.strictEqual(gone(h), undefined);
  });

  it('compares by the stock alone where the file names no account', async () => {
    const h = await onReview([of('1', 'NVDA', '…1111'), of('2', 'KO')], [row('', 'NVDA'), row('', 'KO')]);
    assert.strictEqual(warning(h), `1 of them is in …1111, and this file does not say which account it is from. If it is another one, import the file of …1111 afterwards and ${CHOOSE}`);
    assert.strictEqual(gone(h), undefined);
    await h.act({ action: 'row', row: 0, on: false });
    assert.strictEqual(gone(h), '1 of your 2 Fidelity holdings is not among the rows you import and will be gone: NVDA.');
  });

  it('does not name an account where it cannot tell which of two is meant', async () => {
    const h = await onReview([of('1', 'NVDA', A), of('2', 'NVDA', B)], [row('', 'NVDA')]);
    assert.strictEqual(gone(h), '1 of them is not among the rows you import and will be gone: NVDA (1 of 2).');
    await h.act({ action: 'allRows', on: false });
    assert.strictEqual(gone(h), '2 of them are not among the rows you import and will be gone: NVDA (2 holdings).');
  });

  it('lets an account that matches take its row first, and counts each row once', async () => {
    const h = await onReview([of('u', 'NVDA'), of('a', 'NVDA', A)], [row('A', 'NVDA'), row('A', 'KO')]);
    assert.strictEqual(gone(h), '1 of them was imported without an account name. 1 of your 2 Fidelity holdings is not among the rows you import and will be gone: NVDA (1 of 2).');
  });

  it('says "none" rather than "4 of your 4" when everything goes', async () => {
    const h = await onReview([of('a', 'NVDA', A), of('b', 'KO', A), of('c', 'MSFT'), of('d', 'T')], [row('A', 'NVDA')]);
    await h.act({ action: 'allRows', on: false });
    assert.strictEqual(gone(h), '2 of them were imported without an account name. None of your 4 Fidelity holdings is among the rows you import. All will be gone: NVDA, KO, MSFT and T.');
  });

  it('gives no total for a stock while holdings in other accounts are not in it', async () => {
    const h = await onReview([of('1', 'NVDA', A), of('2', 'NVDA'), of('3', 'NVDA', B)], [row('A', 'NVDA'), row('', 'KO')]);
    assert.strictEqual(gone(h), '1 more is not among the rows you import and will be gone: NVDA. 1 of your 3 Fidelity holdings was imported without an account name.');
  });

  it('says nothing of missing account names while every such holding is among the ticked rows', async () => {
    const h = await onReview([of('u', 'NVDA')], [row('A', 'NVDA'), row('A', 'KO')]);
    assert.deepStrictEqual([warning(h), gone(h)], [undefined, undefined]);
    await h.act({ action: 'row', row: 0, on: false });
    assert.deepStrictEqual([warning(h), gone(h)], [undefined, 'It was imported without an account name. It is not among the rows you import and will be gone: NVDA.']);
  });

  it('counts an account that only has rows which are left out as being in the file, and names what was in it', async () => {
    const h = await onReview([of('1', 'NVDA', A), of('2', 'KO', B)], [row('A', 'NVDA'), row('B', 'SPAXX**')]);
    assert.strictEqual(warning(h), undefined);
    assert.strictEqual(gone(h), '1 of them is not among the rows you import and will be gone: KO.');
  });

  it('counts other accounts, names what else goes, and says which had no account name', async () => {
    const h = await onReview([of('1', 'NVDA', A), of('2', 'KO'), of('3', 'T', B), of('4', 'VZ', B)], [row('C', 'NVDA')]);
    assert.strictEqual(
      warning(h),
      `3 of them are in other accounts and will be gone: 1 in ${A} and 2 in ${B}. This file does not seem to have those accounts. If you still need them, import those accounts' files afterwards and ${CHOOSE}`,
    );
    assert.strictEqual(gone(h), '1 more is not among the rows you import and will be gone: KO. 1 of your 4 Fidelity holdings was imported without an account name.');
  });

  it('raises no alarm for a holding without an account name that is in the file', async () => {
    const h = await onReview([of('1', 'NVDA')], [row('A', 'NVDA')]);
    assert.deepStrictEqual([warning(h), gone(h)], [undefined, undefined]);
  });

  it('compares account names as they are stored', async () => {
    const composed = 'Caf\u00e9';
    const h = await onReview([of('1', 'NVDA', `…1111 ${composed}`)], [['Cafe\u0301', 'NVDA', 1, 1, '', 'X00001111']]);
    assert.deepStrictEqual([warning(h), gone(h)], [undefined, undefined]);
  });
});

describe('import: what will be gone, as rows are ticked', () => {
  const sentence = (h: SessionHarness) => sentences(h, 'replace-broker').gone;
  const tick = (h: SessionHarness, i: number, on: boolean) => h.act({ action: 'row', row: i, on });
  const mine = (symbols: string[], account = A, market: Market = 'US') => symbols.map((s, i) => held(`${s}${market}${i}`, s, 'Fidelity', account, market));

  it('follows the ticks', async () => {
    const h = await onReview(mine(['NVDA', 'KO']), [row('A', 'NVDA'), row('A', 'KO')]);
    assert.strictEqual(sentence(h), undefined);
    await tick(h, 0, false);
    assert.strictEqual(sentence(h), '1 of them is not among the rows you import and will be gone: NVDA.');
    await tick(h, 1, false);
    assert.strictEqual(sentence(h), '2 of them are not among the rows you import and will be gone: NVDA and KO.');
    await h.act({ action: 'allRows', on: true });
    assert.strictEqual(sentence(h), undefined);
  });

  it('names at most five and counts the rest', async () => {
    const h = await onReview(mine(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'NVDA']), [row('A', 'NVDA')]);
    assert.strictEqual(sentence(h), '9 of them are not among the rows you import and will be gone: A, B, C, D, E and 4 more.');
  });

  it('speaks of one old holding as "it"', async () => {
    const h = await onReview(mine(['KO']), [row('A', 'NVDA')]);
    assert.strictEqual(sentence(h), 'It is not among the rows you import and will be gone: KO.');
  });

  it('lets each row stand for one old holding', async () => {
    const h = await onReview([...mine(['KO', 'KO', 'KO']), ...mine(['T'])], [row('A', 'KO'), row('A', 'T')]);
    assert.strictEqual(sentence(h), '2 of them are not among the rows you import and will be gone: KO (2 holdings).');
  });

  it('says which one is meant when the symbol is among the rows too', async () => {
    const markets = await onReview([held('n', '500325', 'Fidelity', A, 'NSE'), held('k', 'NVDA', 'Fidelity', A)], [row('A', 'NVDA')]);
    assert.strictEqual(sentence(markets), '1 of them is not among the rows you import and will be gone: 500325.');
    // The one of the account that is imported comes second, so that only its account tells the two apart.
    const h = await onReview([held('second', 'NVDA', 'Fidelity', B), held('first', 'NVDA', 'Fidelity', A)], [row('A', 'NVDA'), row('B', 'MSFT')]);
    assert.strictEqual(sentence(h), '1 of them is not among the rows you import and will be gone: NVDA in …2222.');
    const listing = await onReview(mine(['NVDA'], A, 'NSE'), [row('A', 'NVDA')]);
    assert.strictEqual(sentence(listing), 'It is not among the rows you import and will be gone: NVDA (NSE).');
  });

  it('keeps account names in the list short: the digits, or else the start of the name', async () => {
    const long = 'Joint with a very long account name for the trustee';
    const h = await onReview([held('a', 'NVDA', 'Fidelity', long), held('b', 'NVDA', 'Fidelity', 'Roth')], [['Roth', 'NVDA', 1, 1, '', ''], [long, 'KO', 1, 1, '', '']]);
    assert.strictEqual(sentence(h), '1 of them is not among the rows you import and will be gone: NVDA in Joint with a very long\u2026.');
  });

  it('counts holdings, not names, after the first five', async () => {
    const h = await onReview(mine(['A', 'B', 'C', 'D', 'E', 'KO', 'KO', 'KO']), [row('A', 'NVDA')]);
    assert.strictEqual(sentence(h), '8 of them are not among the rows you import and will be gone: A, B, C, D, E and 3 more.');
  });

  it('includes what the file has but cannot be imported', async () => {
    const h = sessionHarness(mine(['NVDA', 'KO', 'QQQQ']));
    h.lookups.answers = { QQQQ: 'missing' };
    await h.choose(fidelityFile([row('A', 'NVDA'), row('A', 'QQQQ'), ['Individual', 'KO', 2, 0, '', 'X00001111']]));
    assert.strictEqual(sentence(h), '2 of them are not among the rows you import and will be gone: KO and QQQQ.');
    assert.strictEqual(review(h).leftOut.length, 2);
  });
});

describe('import: what will be there twice', () => {
  const twice = (h: SessionHarness, mode: ImportMode = 'add') => sentences(h, mode).twice;

  it('names what was typed by hand and is ticked, at most five of them', async () => {
    const symbols = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const h = await onReview(symbols.map((s) => held(s, s)), symbols.map((s) => row('A', s)));
    assert.strictEqual(twice(h), 'You already have A, B, C, D, E and 2 more, added by hand. They will be there twice.');
    for (let i = 2; i < 7; i++) await h.act({ action: 'row', row: i, on: false });
    assert.strictEqual(twice(h), 'You already have A and B, added by hand. They will be there twice.');
    await h.act({ action: 'allRows', on: false });
    assert.strictEqual(twice(h), undefined);
  });

  it('names a symbol once, however many rows and holdings have it', async () => {
    const h = await onReview([held('h', 'NVDA'), held('i', 'NVDA')], [row('A', 'NVDA'), row('B', 'NVDA')]);
    assert.strictEqual(twice(h), 'You already have NVDA, added by hand. It will be there twice.');
  });

  it('takes the same symbol on another market for another share', () => {
    const item = (market: Market) => ({ symbol: 'TCS', market, quantity: 1, buyPrice: 1 });
    assert.deepStrictEqual(alsoByHand([{ symbol: 'TCS', market: 'NSE' }], [item('NSE')]), ['TCS']);
    assert.deepStrictEqual(alsoByHand([{ symbol: 'TCS', market: 'NSE' }], [item('BSE')]), []);
    assert.deepStrictEqual(alsoByHand([{ symbol: 'TCS', market: 'US' }], [item('NSE')]), []);
  });

  it('does not count another market, or another broker', async () => {
    const h = await onReview([held('n', 'NVDA', undefined, undefined, 'NSE'), held('s', 'NVDA', 'Schwab')], [row('A', 'NVDA')]);
    assert.strictEqual(twice(h), undefined);
  });

  it('notices holdings that were typed in meanwhile, although the numbers stay the same', async () => {
    const h = await onReview([held('h', 'KO')], [row('A', 'NVDA')]);
    h.elsewhere([held('x', 'NVDA')]);
    await h.clickImport();
    assert.strictEqual(h.applied.length, 0);
    assert.strictEqual(twice(h), 'You already have NVDA, added by hand. It will be there twice.');
    assert.ok(review(h).notice);
  });
});
