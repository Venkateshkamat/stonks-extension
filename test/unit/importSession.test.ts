import * as assert from 'assert';
import { columnsProblem, ImportSession, PickedFile } from '../../src/import/session';
import { MAX_IMPORT_BYTES } from '../../src/import/readFile';
import { buildImportModel } from '../../src/panel/importModel';
import { Holding } from '../../src/types';
import { deferred, fidelityFile, held, picked, PLAIN, SessionHarness, sessionHarness, unknownFile } from '../importSetup';
import { SAMPLES } from '../importSamples';
import { settle } from '../visualsHelpers';
import { buildXlsx } from '../xlsxBuilder';

const TWO = () => fidelityFile([['Individual', 'AAPL', 2, 100], ['ROTH IRA', 'MSFT', 3, 200]]);
/** Two hand-typed holdings, two earlier ones from Fidelity and one from another broker. */
const HELD = (): Holding[] => [held('h1', 'KO'), held('f1', 'NVDA', 'Fidelity', 'Individual'), held('f2', 'AMD', 'Fidelity', 'ROTH IRA'), held('s1', 'COST', 'Schwab'), held('h2', 'IBM')];

const ids = (h: SessionHarness) => h.store.list().map((x) => (x.source ? `${x.symbol}@${x.source.broker}` : x.symbol));

/** A session on the review of `file`. */
async function reviewing(holdings: Holding[] = [], file: PickedFile = TWO()): Promise<SessionHarness> {
  const h = sessionHarness(holdings);
  await h.choose(file);
  assert.strictEqual(h.step(), 'review');
  return h;
}

/** A session on the column step of an unknown file, with the broker named. */
async function matching(lines: string[] = PLAIN, broker = 'My broker'): Promise<SessionHarness> {
  const h = sessionHarness();
  await h.choose(unknownFile(lines));
  assert.strictEqual(h.step(), 'columns');
  if (broker) await h.act({ action: 'broker', text: broker });
  return h;
}

const mapping = (h: SessionHarness) => {
  const s = h.session.state;
  assert.ok(s.step === 'columns');
  return s.mapping;
};
const errorOf = (h: SessionHarness) => (h.session.state as { error?: string }).error;
/** The numbers of the holdings that are there already, without the lists behind the sentences. */
const numbers = (h: SessionHarness) => {
  const { matched: _matched, hand: _hand, ...counts } = h.review().held;
  return counts;
};

describe('ImportSession: choosing the file', () => {
  it('stays on the start screen when the file dialog is cancelled', async () => {
    const h = sessionHarness();
    await h.act({ action: 'choose' });
    assert.deepStrictEqual([h.dialogs.picks, h.step(), h.changes, h.ends], [1, 'start', 0, []]);
  });

  it('opens one dialog however often Choose is clicked, and another once that one is closed', async () => {
    const h = sessionHarness();
    const open = deferred<PickedFile | undefined>();
    h.dialogs.files.push(open.promise);
    h.session.act({ action: 'choose' });
    h.session.act({ action: 'choose' });
    await h.act({ action: 'choose' });
    assert.strictEqual(h.dialogs.picks, 1);
    open.resolve(undefined);
    await settle();
    await h.act({ action: 'choose' });
    assert.strictEqual(h.dialogs.picks, 2);
  });

  it('refuses a file that is too large without reading it', async () => {
    const h = sessionHarness();
    const file = picked('big.csv', 'a,b', MAX_IMPORT_BYTES + 1);
    await h.choose(file);
    assert.deepStrictEqual([h.step(), errorOf(h), file.reads], ['start', 'This file is larger than 10 MB. Export only your holdings and try again.', 0]);
  });

  it('shows the message of a file that cannot be read as it is, and one fixed sentence for anything else', async () => {
    const h = sessionHarness();
    await h.choose(picked('a.pdf', '%PDF-1.4'));
    assert.strictEqual(errorOf(h), 'This is a PDF, which cannot be imported. Export your holdings as CSV or Excel instead.');
    await h.choose(picked('e.csv', ''));
    assert.strictEqual(errorOf(h), 'This file is empty.');
    const broken: PickedFile = { name: 'x.csv', size: 1, read: async () => Promise.reject(new Error('EACCES /Users/someone/secret-123456.csv')) };
    await h.choose(broken);
    assert.deepStrictEqual([h.step(), errorOf(h), h.session.reading], ['start', 'This file could not be read. Check that it is a CSV or Excel file and try again.', false]);
    await h.choose(TWO());
    assert.strictEqual(h.step(), 'review', 'the next file can be chosen');
  });

  it('says that it is reading while it reads', async () => {
    const h = sessionHarness();
    const bytes = deferred<Uint8Array>();
    await h.choose({ name: 'a.csv', size: 1, read: () => bytes.promise });
    assert.deepStrictEqual([h.step(), h.session.reading], ['start', true]);
    bytes.resolve(await TWO().read());
    await settle();
    assert.deepStrictEqual([h.step(), h.session.reading], ['review', false]);
  });

  it('shows why a known broker file cannot be imported, and lets another one be chosen', async () => {
    const h = sessionHarness();
    await h.choose(picked('v.csv', 'Account Number,Investment Name,Symbol,Shares,Share Price,Total Value\n1,Fund,VTI,2,3,6'));
    const s = h.session.state;
    assert.ok(s.step === 'unsupported' && /Vanguard/.test(s.message));
    await h.choose(TWO());
    assert.strictEqual(h.step(), 'review');
  });

  it('does nothing with a file that arrives after the import was cancelled', async () => {
    const h = sessionHarness();
    const open = deferred<PickedFile | undefined>();
    h.dialogs.files.push(open.promise);
    await h.act({ action: 'choose' });
    await h.act({ action: 'cancel' });
    const file = TWO();
    open.resolve(file);
    await settle();
    assert.deepStrictEqual([h.ends, h.step(), file.reads, h.lookups.asked], [[undefined], 'start', 0, []]);
  });

  it('does nothing with bytes that arrive after the panel was closed', async () => {
    const h = sessionHarness();
    const bytes = deferred<Uint8Array>();
    await h.choose({ name: 'a.csv', size: 1, read: () => bytes.promise });
    h.session.dispose();
    const changes = h.changes;
    bytes.resolve(await TWO().read());
    await settle();
    assert.deepStrictEqual([h.step(), h.changes, h.lookups.asked, h.ends], ['start', changes, [], []]);
  });

  it('ends at once when cancelled where nothing would be lost', async () => {
    const start = sessionHarness();
    await start.act({ action: 'cancel' });
    assert.deepStrictEqual([start.ends, start.session.leaving], [[undefined], undefined]);
    const nothing = sessionHarness();
    await nothing.choose(fidelityFile([['Individual', 'SPAXX**', 1, 1]]));
    assert.strictEqual(nothing.review().rows.length, 0);
    await nothing.act({ action: 'cancel' });
    assert.deepStrictEqual(nothing.ends, [undefined]);
  });
});

describe('ImportSession: matching columns', () => {
  it('starts from the guess, with no broker name, and asks for one', async () => {
    const h = await matching(PLAIN, '');
    assert.deepStrictEqual(mapping(h), { sheet: 0, headerRow: 0, market: 'US', broker: '', symbol: 0, quantity: 1, price: 2 });
    const problem = () => {
      const s = h.session.state;
      assert.ok(s.step === 'columns');
      return columnsProblem(s);
    };
    assert.strictEqual(problem(), 'Enter the name of your broker.');
    for (const name of ['Other', ' other ', '---', '   ']) {
      await h.act({ action: 'broker', text: name });
      assert.strictEqual(problem(), 'Enter the name of your broker.', `"${name}" is no name`);
      await h.act({ action: 'continue' });
      assert.strictEqual(h.step(), 'columns');
    }
    await h.act({ action: 'broker', text: 'Another' });
    assert.strictEqual(problem(), undefined);
  });

  it('says what is missing, in order, and does not go on', async () => {
    const h = await matching();
    const problem = async (field: 'symbol' | 'quantity' | 'price', column?: number) => {
      await h.act({ action: 'column', field, column });
      await h.act({ action: 'continue' });
      assert.strictEqual(h.step(), 'columns');
      return columnsProblem(h.session.state as Parameters<typeof columnsProblem>[0]);
    };
    assert.strictEqual(await problem('price'), 'Choose the column with the purchase price or the total cost.');
    assert.strictEqual(await problem('quantity'), 'Choose the column with the quantity.');
    assert.strictEqual(await problem('symbol'), 'Choose the column with the symbol or the ISIN.');
    await h.act({ action: 'column', field: 'symbol', column: 0 });
    await h.act({ action: 'column', field: 'quantity', column: 1 });
    assert.strictEqual(await problem('price', 1), 'The same column is chosen twice.');
    assert.deepStrictEqual(h.lookups.asked, []);
  });

  it('collapses spaces in the broker name and cuts it to 40 characters', async () => {
    const h = await matching(PLAIN, '');
    await h.act({ action: 'broker', text: 'My \t  Broker ' });
    assert.strictEqual(mapping(h).broker, 'My Broker ');
    await h.act({ action: 'broker', text: 'x'.repeat(100) });
    assert.strictEqual(mapping(h).broker, 'x'.repeat(40));
  });

  it('ignores columns, sheets and title rows that the file does not have', async () => {
    const h = await matching();
    const before = { ...mapping(h) };
    const rev = h.session.rev;
    await h.act({ action: 'column', field: 'account', column: 5 });
    await h.act({ action: 'column', field: 'account', column: 4000 });
    await h.act({ action: 'sheet', sheet: 1 });
    await h.act({ action: 'sheet', sheet: 0 });
    await h.act({ action: 'headerRow', row: 3 });
    await h.act({ action: 'headerRow', row: 0 });
    await h.act({ action: 'row', row: 0, on: false });
    await h.act({ action: 'checkAgain' });
    assert.deepStrictEqual([mapping(h), h.session.rev], [before, rev]);
    await h.act({ action: 'column', field: 'account', column: 4 });
    assert.strictEqual(mapping(h).account, 4);
  });

  it('clears the choices when another row holds the titles', async () => {
    const h = await matching();
    const layout = h.session.layout;
    await h.act({ action: 'headerRow', row: -1 });
    assert.deepStrictEqual(mapping(h), { sheet: 0, headerRow: -1, market: 'US', broker: 'My broker' });
    assert.ok(h.session.layout > layout, 'the form is built anew');
  });

  it('checks the holdings and keeps the choices when that is cancelled', async () => {
    const h = await matching();
    await h.act({ action: 'column', field: 'account', column: 4 });
    const chosen = { ...mapping(h) };
    h.lookups.hold();
    await h.act({ action: 'continue' });
    assert.strictEqual(h.step(), 'checking');
    await h.act({ action: 'cancel' });
    assert.deepStrictEqual([h.step(), mapping(h)], ['columns', chosen]);
    await h.lookups.release();
    assert.strictEqual(h.step(), 'columns', 'the late answers are ignored');
    await h.act({ action: 'continue' });
    assert.deepStrictEqual([h.step(), h.review().broker, h.review().rows.length], ['review', 'My broker', 2]);
  });

  it('says when nothing can be read with the chosen columns, until a choice changes', async () => {
    const h = await matching(['Ticker,Units,Average price', 'AAPL,abc,150']);
    await h.act({ action: 'column', field: 'quantity', column: 0 });
    await h.act({ action: 'column', field: 'symbol', column: 1 });
    await h.act({ action: 'continue' });
    assert.deepStrictEqual([h.step(), errorOf(h)], ['columns', 'With these columns, no row can be read as a holding. Check your choices.']);
    await h.act({ action: 'market', market: 'NSE' });
    assert.strictEqual(errorOf(h), undefined);
  });

  it('does not take a broker name that nothing is left of once it is stored', async () => {
    const h = await matching(PLAIN, 'me@example.com');
    const problem = () => columnsProblem(h.session.state as Parameters<typeof columnsProblem>[0]);
    assert.strictEqual(problem(), 'Enter the name of your broker.', 'it would be stored as "Other"');
    await h.act({ action: 'broker', text: 'other me@example.com' });
    assert.strictEqual(problem(), 'Enter the name of your broker.');
    await h.act({ action: 'continue' });
    assert.strictEqual(h.step(), 'columns');
    await h.act({ action: 'broker', text: 'Mine me@example.com' });
    assert.strictEqual(problem(), undefined);
  });

  it('gives the reason the parser has when nothing can be read', async () => {
    const h = await matching(['Ticker,Units,Average price,Currency', 'AAPL,1,150,INR', 'MSFT,1,300,INR']);
    await h.act({ action: 'market', market: 'US' });
    await h.act({ action: 'continue' });
    assert.deepStrictEqual([h.step(), errorOf(h)], ['columns', 'The prices in this file are in rupees, but the market chosen needs US dollars, so nothing was read.']);
  });

  it('names the most common reason when the parser has no note', async () => {
    const h = await matching(['Ticker,Units,Average price', 'AAPL,1,', 'MSFT,1,', 'SPAXX,1,1']);
    await h.act({ action: 'continue' });
    const s = h.session.state;
    assert.ok(s.step === 'columns');
    assert.deepStrictEqual([s.error, s.reason], ['With these columns, no row can be read as a holding. Check your choices.', 'no-price']);
    await h.act({ action: 'broker', text: 'B' });
    assert.ok(h.session.state.step === 'columns' && h.session.state.reason === undefined);
  });

  it('does not take the note about rows that are not listed for the reason', async () => {
    const h = await matching(['Ticker,Units,Average price', ...Array.from({ length: 501 }, () => 'AAPL,1,')]);
    await h.act({ action: 'continue' });
    const s = h.session.state;
    assert.ok(s.step === 'columns');
    assert.deepStrictEqual([s.error, s.reason], ['With these columns, no row can be read as a holding. Check your choices.', 'no-price']);
  });

  it('keeps the broker name when another worksheet is chosen', async () => {
    const h = sessionHarness();
    const rows = [['Ticker', 'Units', 'Average price'], ['AAPL', 1, 2]];
    await h.choose(picked('b.xlsx', buildXlsx([{ name: 'One', rows }, { name: 'Two', rows }])));
    await h.act({ action: 'broker', text: 'My broker' });
    await h.act({ action: 'sheet', sheet: 1 });
    assert.deepStrictEqual([mapping(h).sheet, mapping(h).broker], [1, 'My broker']);
  });

  it('asks before the choices are thrown away, and keeps or discards as told', async () => {
    const h = await matching();
    await h.act({ action: 'cancel' });
    assert.deepStrictEqual([h.session.leaving, h.ends, h.step()], [{ view: undefined }, [], 'columns']);
    await h.act({ action: 'keep' });
    assert.strictEqual(h.session.leaving, undefined);
    await h.act({ action: 'discard' });
    assert.deepStrictEqual(h.ends, [], 'nothing was asked, so there is nothing to discard');
    h.session.leave('crypto');
    await h.act({ action: 'discard' });
    assert.deepStrictEqual(h.ends, ['crypto']);
  });

  it('asks too when leaving while it checks the chosen columns', async () => {
    const h = await matching();
    h.lookups.hold();
    await h.act({ action: 'continue' });
    h.session.leave('heatmap');
    assert.deepStrictEqual([h.session.leaving, h.ends], [{ view: 'heatmap' }, []]);
    await h.act({ action: 'discard' });
    await h.lookups.release();
    assert.deepStrictEqual([h.ends, h.step()], [['heatmap'], 'start']);
  });
});

describe('ImportSession: checking the symbols', () => {
  it('reports the progress, then shows the review', async () => {
    const h = sessionHarness();
    h.lookups.hold();
    await h.choose(fidelityFile([['Individual', 'AAPL', 2, 100], ['ROTH IRA', 'AAPL', 1, 90], ['ROTH IRA', 'MSFT', 3, 200]]));
    assert.deepStrictEqual(h.session.state, { step: 'checking', done: 0, total: 2 });
    await h.lookups.release();
    assert.deepStrictEqual([h.step(), h.review().rows.length], ['review', 3]);
  });

  it('goes back to the start and asks no more when cancelled', async () => {
    const h = sessionHarness();
    h.lookups.hold();
    await h.choose(fidelityFile(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((s) => ['Individual', `ZZ${s}`, 1, 1])));
    const asked = h.lookups.asked.length;
    assert.ok(asked > 0 && asked < 8);
    await h.act({ action: 'cancel' });
    assert.deepStrictEqual([h.step(), h.ends], ['start', []]);
    await h.lookups.release();
    assert.deepStrictEqual([h.step(), h.lookups.asked.length], ['start', asked]);
  });

  it('stops everything when the panel is closed', async () => {
    const h = sessionHarness();
    h.lookups.hold();
    await h.choose(TWO());
    h.session.dispose();
    const changes = h.changes;
    await h.lookups.release();
    await h.act({ action: 'choose' });
    h.session.leave('crypto');
    h.session.holdingsChanged();
    assert.deepStrictEqual([h.step(), h.changes, h.ends, h.dialogs.picks], ['start', changes, [], 1]);
  });

  it('passes only symbols and ISINs on', async () => {
    const h = sessionHarness();
    await h.choose(SAMPLES.fidelity && picked(SAMPLES.fidelity.fileName, SAMPLES.fidelity.bytes));
    assert.deepStrictEqual(h.lookups.asked.sort(), ['US:FXAIX', 'US:NVDA']);
  });

  it('keeps the rows that could not be checked, and checks only those again', async () => {
    const h = sessionHarness();
    h.lookups.answers = { AAPL: 'offline' };
    await h.choose(TWO());
    assert.deepStrictEqual(h.review().rows.map((r) => [r.found.check, r.ticked]), [['unchecked', true], ['found', true]]);
    await h.act({ action: 'row', row: 0, on: false });
    h.lookups.answers = {};
    h.lookups.asked = [];
    await h.act({ action: 'checkAgain' });
    assert.deepStrictEqual(h.lookups.asked, ['US:AAPL']);
    assert.deepStrictEqual(h.review().rows.map((r) => [r.found.check, r.ticked]), [['found', false], ['found', true]], 'the tick stays');
    h.lookups.asked = [];
    await h.act({ action: 'checkAgain' });
    assert.deepStrictEqual([h.lookups.asked, h.step()], [[], 'review'], 'there is nothing left to check');
  });

  it('goes back to the review as it was when checking again is cancelled', async () => {
    const h = sessionHarness();
    h.lookups.offline = true;
    await h.choose(TWO());
    await h.act({ action: 'mode', mode: 'add' });
    h.lookups.hold();
    await h.act({ action: 'checkAgain' });
    assert.strictEqual(h.step(), 'checking');
    await h.act({ action: 'cancel' });
    await h.lookups.release();
    assert.deepStrictEqual([h.step(), h.review().mode, h.review().rows.map((r) => r.found.check)], ['review', 'add', ['unchecked', 'unchecked']]);
  });

  it('does not offer a symbol that cannot be priced, and ticks one that turns up on checking again', async () => {
    const h = sessionHarness();
    h.lookups.answers = { MSFT: 'missing' };
    await h.choose(picked('p.csv', ['ISIN,Ticker,Units,Average price', ',MSFT,1,2', ',AAPL,1,2'].join('\n')));
    await h.act({ action: 'broker', text: 'B' });
    await h.act({ action: 'continue' });
    assert.deepStrictEqual(h.review().rows.map((r) => r.item?.symbol), [undefined, 'AAPL']);
    await h.act({ action: 'row', row: 0, on: true });
    await h.clickImport();
    assert.deepStrictEqual(ids(h), ['AAPL@B']);
  });
});

describe('ImportSession: the review and the import', () => {
  it('replaces the holdings of the broker unless told otherwise, in one save', async () => {
    const h = await reviewing(HELD());
    assert.deepStrictEqual([h.review().mode, numbers(h)], ['replace-broker', { all: 5, byHand: 2, broker: 2, elsewhere: [] }]);
    await h.clickImport();
    assert.strictEqual(h.applied.length, 1);
    assert.deepStrictEqual(ids(h), ['KO', 'AAPL@Fidelity', 'MSFT@Fidelity', 'COST@Schwab', 'IBM']);
    assert.deepStrictEqual(h.ends, ['stocks']);
    assert.deepStrictEqual(h.dialogs.messages.map((m) => [m.text, m.button]), [['Imported 2 holdings from Fidelity and replaced 2.', 'Undo']]);
    assert.strictEqual(h.dialogs.questions.length, 0, 'nothing is asked');
  });

  it('saves the buy dates of the file: from the tax lots of a known broker, and from a matched column', async () => {
    const saved = (h: SessionHarness) => h.store.list().map((x) => [x.symbol, x.buyDate]);
    const known = await reviewing([], picked(SAMPLES.m1Lots.fileName, SAMPLES.m1Lots.bytes));
    await known.clickImport();
    assert.deepStrictEqual(saved(known), [['VOO', '2023-06-01'], ['SCHD', '2024-02-02']]);

    const matched = await matching();
    await matched.act({ action: 'column', field: 'date', column: 3 });
    await matched.act({ action: 'continue' });
    await matched.clickImport();
    assert.deepStrictEqual(saved(matched), [['AAPL', '2024-03-05'], ['MSFT', undefined]]);
  });

  it('keeps everything with "add"', async () => {
    const h = await reviewing(HELD());
    await h.act({ action: 'mode', mode: 'add' });
    await h.clickImport();
    assert.deepStrictEqual(ids(h), ['KO', 'NVDA@Fidelity', 'AMD@Fidelity', 'COST@Schwab', 'IBM', 'AAPL@Fidelity', 'MSFT@Fidelity']);
    assert.strictEqual(h.dialogs.messages[0].text, 'Imported 2 holdings from Fidelity.');
  });

  it('asks before it deletes everything, and deletes nothing on no', async () => {
    const h = await reviewing(HELD());
    await h.act({ action: 'mode', mode: 'replace-all' });
    await h.clickImport();
    assert.deepStrictEqual([h.applied.length, h.review().saving], [0, true]);
    assert.deepStrictEqual(h.dialogs.questions.map((q) => [q.text, q.detail, q.button]), [['Delete all 5 holdings and import 2 from Fidelity?', 'This includes 2 holdings you added by hand.', 'Delete and import']]);
    h.dialogs.questions[0].answer(false);
    await settle();
    assert.deepStrictEqual([h.applied.length, h.review().saving, h.ends, h.store.list().length], [0, false, [], 5]);
    await h.clickImport();
    h.dialogs.questions[1].answer(true);
    await settle();
    assert.deepStrictEqual([h.applied.length, ids(h)], [1, ['AAPL@Fidelity', 'MSFT@Fidelity']]);
    assert.strictEqual(h.dialogs.messages[0].text, 'Imported 2 holdings from Fidelity and deleted 5.');
  });

  it('says in the question how much of what goes was typed by hand', async () => {
    const detail = async (holdings: Holding[]) => {
      const h = await reviewing(holdings);
      await h.act({ action: 'mode', mode: 'replace-all' });
      await h.clickImport();
      return h.dialogs.questions[0].detail;
    };
    assert.strictEqual(await detail([held('a', 'KO'), held('b', 'T')]), 'You added them by hand.');
    assert.strictEqual(await detail([held('a', 'KO')]), 'You added it by hand.');
    assert.strictEqual(await detail([held('a', 'KO'), held('s', 'T', 'Schwab')]), 'This includes 1 holding you added by hand.');
    assert.strictEqual(await detail([held('s', 'T', 'Schwab')]), '');
  });

  it('clears the error of an earlier try when the symbols are checked again', async () => {
    const h = sessionHarness(HELD());
    h.lookups.offline = true;
    await h.choose(TWO());
    h.memento.update = async () => Promise.reject(new Error('disk full'));
    await h.clickImport();
    assert.ok(h.review().error);
    h.lookups.hold();
    await h.act({ action: 'checkAgain' });
    await h.act({ action: 'cancel' });
    assert.deepStrictEqual([h.step(), h.review().error], ['review', undefined]);
  });

  it('imports only the ticked rows, and nothing when none is', async () => {
    const h = await reviewing(HELD());
    await h.act({ action: 'allRows', on: false });
    await h.clickImport();
    assert.deepStrictEqual([h.applied.length, h.step(), h.store.list().length], [0, 'review', 5], 'an import of nothing never empties anything');
    await h.act({ action: 'row', row: 1, on: true });
    await h.act({ action: 'row', row: 7, on: true });
    await h.clickImport();
    assert.deepStrictEqual(ids(h), ['KO', 'MSFT@Fidelity', 'COST@Schwab', 'IBM']);
  });

  it('imports once when Import is clicked twice, and ignores everything while it saves', async () => {
    const h = await reviewing(HELD());
    const rev = h.session.rev;
    const save = deferred<void>();
    const update = h.memento.update.bind(h.memento);
    h.memento.update = async (k, v) => {
      await save.promise;
      await update(k, v);
    };
    h.session.act({ action: 'import', rev });
    await h.act({ action: 'import', rev });
    await h.act({ action: 'import', rev: h.session.rev });
    for (const a of [{ action: 'cancel' }, { action: 'discard' }, { action: 'choose' }, { action: 'row', row: 0, on: false }, { action: 'mode', mode: 'replace-all' }] as const) await h.act(a);
    h.session.leave('crypto');
    assert.deepStrictEqual([h.applied.length, h.review().saving, h.session.leaving, h.ends, h.dialogs.picks, h.review().mode], [1, true, undefined, [], 1, 'replace-broker']);
    save.resolve();
    await settle();
    assert.deepStrictEqual([h.applied.length, h.ends, h.dialogs.messages.length], [1, ['stocks'], 1]);
  });

  it('does not import when the screen the user saw is out of date', async () => {
    const h = await reviewing(HELD());
    const rev = h.session.rev;
    await h.act({ action: 'mode', mode: 'replace-all' });
    await h.act({ action: 'import', rev });
    assert.deepStrictEqual([h.applied.length, h.dialogs.questions.length], [0, 0]);
  });

  it('goes to the Crypto view when everything imported is crypto', async () => {
    const h = sessionHarness();
    await h.choose(picked(SAMPLES.coinbase.fileName, SAMPLES.coinbase.bytes));
    await h.clickImport();
    assert.deepStrictEqual(h.ends, ['crypto']);
  });

  it('stays on the review with one sentence when saving fails, and can try again', async () => {
    const h = await reviewing(HELD());
    const update = h.memento.update.bind(h.memento);
    h.memento.update = async () => Promise.reject(new Error('disk full: AAPL 2 100'));
    await h.clickImport();
    assert.deepStrictEqual([h.step(), h.review().error, h.review().saving, h.ends, h.dialogs.messages.length], ['review', 'Your holdings could not be saved. Try again.', false, [], 0]);
    assert.strictEqual(h.store.list().length, 5);
    h.memento.update = update;
    await h.clickImport();
    assert.deepStrictEqual([h.ends, h.store.list().length], [['stocks'], 5]);
  });

  it('says so instead of importing when the holdings changed in another window', async () => {
    const h = await reviewing(HELD());
    h.elsewhere([...HELD(), held('f3', 'VTI', 'Fidelity', 'Joint')]);
    await h.clickImport();
    assert.deepStrictEqual([h.applied.length, h.review().held.broker, h.review().held.elsewhere], [0, 3, [{ account: 'Joint', count: 1 }]]);
    assert.strictEqual(h.review().notice, 'Your holdings have changed in the meantime. Check the numbers again before you import.');
    await h.clickImport();
    assert.strictEqual(h.applied.length, 1, 'with the new numbers seen it goes ahead');
  });

  it('does not ask to delete with numbers that are already out of date', async () => {
    const h = await reviewing(HELD());
    await h.act({ action: 'mode', mode: 'replace-all' });
    h.elsewhere([...HELD(), held('h3', 'PEP')]);
    await h.clickImport();
    assert.deepStrictEqual([h.dialogs.questions.length, h.applied.length, h.review().held.all], [0, 0, 6]);
    assert.ok(h.review().notice);
  });

  it('updates the numbers when told that the holdings changed, and only then', async () => {
    const h = await reviewing(HELD());
    const changes = h.changes;
    h.session.holdingsChanged();
    assert.strictEqual(h.changes, changes, 'a refresh of the quotes changes nothing');
    h.elsewhere(HELD().slice(0, 1));
    h.session.holdingsChanged();
    assert.deepStrictEqual([h.changes, numbers(h)], [changes + 1, { all: 1, byHand: 1, broker: 0, elsewhere: [] }]);
    await h.act({ action: 'mode', mode: 'replace-all' });
    assert.strictEqual(h.review().notice, undefined, 'the notice goes with the next choice');
  });

  it('keeps "add" chosen when another window brings holdings of the broker meanwhile', async () => {
    const h = await reviewing([held('h1', 'KO')]);
    h.elsewhere([held('h1', 'KO'), held('f1', 'NVDA', 'Fidelity')]);
    h.session.holdingsChanged();
    assert.strictEqual(h.review().mode, 'add', 'what was shown as chosen does not turn into "replace"');
    await h.clickImport();
    assert.deepStrictEqual(ids(h), ['KO', 'NVDA@Fidelity', 'AAPL@Fidelity', 'MSFT@Fidelity']);
  });

  it('deletes nothing when holdings came in while the question was open', async () => {
    const h = await reviewing(HELD());
    await h.act({ action: 'mode', mode: 'replace-all' });
    await h.clickImport();
    h.elsewhere([...HELD(), held('h3', 'PEP')]);
    h.dialogs.questions[0].answer(true);
    await settle();
    assert.deepStrictEqual([h.applied.length, h.store.list().length, h.review().held.all, h.review().saving], [0, 6, 6, false]);
    assert.ok(h.review().notice);
  });

  it('saves nothing when the panel is closed while the question is open', async () => {
    const h = await reviewing(HELD());
    await h.act({ action: 'mode', mode: 'replace-all' });
    await h.clickImport();
    h.session.dispose();
    h.dialogs.questions[0].answer(true);
    await settle();
    assert.deepStrictEqual([h.applied.length, h.store.list().length, h.dialogs.messages.length], [0, 5, 0]);
  });

  it('still offers Undo when the panel is closed while it saves', async () => {
    const h = await reviewing(HELD());
    h.session.act({ action: 'import', rev: h.session.rev });
    h.session.dispose();
    await settle();
    assert.deepStrictEqual([h.ends, h.dialogs.messages.map((m) => m.button)], [[], ['Undo']]);
    h.dialogs.messages[0].answer(true);
    await settle();
    assert.deepStrictEqual(h.store.list().map((x) => x.id), HELD().map((x) => x.id));
  });

  it('cannot be discarded or left while it saves, also when it was about to be left', async () => {
    const h = await reviewing(HELD());
    await h.act({ action: 'cancel' });
    assert.ok(h.session.leaving);
    await h.act({ action: 'mode', mode: 'replace-all' });
    await h.clickImport();
    await h.act({ action: 'discard' });
    h.session.leave('crypto');
    assert.deepStrictEqual([h.ends, h.step(), h.review().saving], [[], 'review', true]);
    h.dialogs.questions[0].answer(true);
    await settle();
    assert.deepStrictEqual([h.ends, h.applied.length], [['stocks'], 1]);
  });

  it('does not change the numbers on the screen while it saves', async () => {
    const h = await reviewing(HELD());
    await h.act({ action: 'mode', mode: 'replace-all' });
    await h.clickImport();
    const { held: before } = h.review();
    const changes = h.changes;
    h.elsewhere(HELD().slice(0, 2));
    h.session.holdingsChanged();
    assert.deepStrictEqual([h.changes, h.review().held, h.review().notice], [changes, before, undefined]);
  });

  it('ignores a file from a dialog that was still open when the screen changed', async () => {
    const h = sessionHarness();
    h.lookups.offline = true;
    // Nothing on this review can be imported yet (no symbol for the ISIN), so another file can be chosen.
    await h.choose(picked('i.csv', 'ISIN,Units,Average price\nUS0378331005,1,2'));
    await h.act({ action: 'broker', text: 'B' });
    await h.act({ action: 'continue' });
    assert.deepStrictEqual(h.review().rows.map((r) => [r.item, r.found.retry]), [[undefined, true]]);
    const open = deferred<PickedFile | undefined>();
    h.dialogs.files.push(open.promise);
    await h.act({ action: 'choose' });
    h.lookups.hold();
    await h.act({ action: 'checkAgain' });
    assert.strictEqual(h.step(), 'checking');
    const file = TWO();
    open.resolve(file);
    await settle();
    assert.deepStrictEqual([h.step(), file.reads], ['checking', 0]);
  });

  it('asks before the review is thrown away', async () => {
    const h = await reviewing();
    await h.act({ action: 'cancel' });
    assert.deepStrictEqual([h.ends, h.session.leaving], [[], { view: undefined }]);
    await h.act({ action: 'discard' });
    assert.deepStrictEqual([h.ends, h.step(), h.applied], [[undefined], 'start', []]);
  });
});

describe('ImportSession: two accounts of one broker', () => {
  /** An activity statement of Interactive Brokers, which names its account above the positions. */
  const statement = (account: string) =>
    picked(`${account}.csv`, [
      'Statement,Header,Field Name,Field Value',
      'Account Information,Header,Field Name,Field Value',
      `Account Information,Data,Account,${account}`,
      'Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Quantity,Cost Price,Cost Basis',
      'Open Positions,Data,Summary,Stocks,USD,ADBE,2,100,200',
    ].join('\n'));
  const accounts = (h: SessionHarness) => h.store.list().map((x) => x.source?.account);

  it('warns that the first account will be gone, and keeping everything keeps both', async () => {
    const first = await reviewing([], statement('U1111111'));
    await first.clickImport();
    // The next import is a new session over the same holdings.
    const h = await reviewing(first.store.list(), statement('U2222222'));
    assert.deepStrictEqual(h.review().held.elsewhere, [{ account: '…1111', count: 1 }]);
    const replace = buildImportModel(h.session, { hideAmounts: false }).review!.modes.find((m) => m.value === 'replace-broker')!;
    assert.match(replace.warning!, /in …1111 and will be gone\. This file does not seem to have that account\./);

    await h.act({ action: 'mode', mode: 'add' });
    await h.clickImport();
    assert.deepStrictEqual(accounts(h), ['…1111', '…2222']);
  });

  /** Console's workbook names its account by the client ID; Kite's CSV of the same account names none. */
  const console_ = (client: string, symbols: string[]) =>
    picked(`holdings-${client}.xlsx`, buildXlsx([
      {
        name: 'Equity',
        rows: [
          [null, 'Client ID', client],
          [null, 'Symbol', 'ISIN', 'Sector', 'Quantity Available', 'Quantity Pledged (Margin)', 'Quantity Pledged (Loan)', 'Average Price'],
          ...symbols.map((symbol) => [null, symbol, '', 'ANY', 10, 0, 0, 120.5]),
        ],
      },
    ]));
  const kite = (symbols: string[]) =>
    picked('holdings.csv', ['"Instrument","Qty.","Avg. cost","LTP","Invested","Cur. val","P&L","Net chg.","Day chg."', ...symbols.map((symbol) => `"${symbol}",10,120.5,150,1205,1500,295,24.48,0.5`)].join('\n'));
  /** The review of `next` after `earlier` was imported, and what it says under "replace". */
  async function after(earlier: PickedFile, next: PickedFile, holdings: Holding[] = []) {
    const first = await reviewing(holdings, earlier);
    await first.clickImport();
    const h = await reviewing(first.store.list(), next);
    const says = () => {
      const { gone, warning } = buildImportModel(h.session, { hideAmounts: false }).review!.modes.find((m) => m.value === 'replace-broker')!;
      return { gone, warning };
    };
    return { h, says };
  }
  const UNSAID = 'this file does not say which account it is from';

  const CHOOSE = 'choose "Keep everything and add these".';
  const NOT_AMONG = 'not among the rows you import and will be gone:';

  it('still says what a file without an account does not have, as rows are ticked', async () => {
    const { h, says } = await after(console_('ZZ1111', ['INFY', 'TCS', 'RELIANCE']), kite(['INFY', 'TCS']));
    const warning = `3 of them are in …1111, and ${UNSAID}. If it is another one, ${CHOOSE}`;
    assert.deepStrictEqual(says(), { gone: `1 of them is ${NOT_AMONG} RELIANCE.`, warning });
    await h.act({ action: 'row', row: 0, on: false });
    assert.deepStrictEqual(says(), { gone: `2 of them are ${NOT_AMONG} INFY and RELIANCE.`, warning });
    await h.act({ action: 'allRows', on: false });
    assert.deepStrictEqual(says(), { gone: `3 of them are ${NOT_AMONG} INFY, TCS and RELIANCE.`, warning });
  });

  it('says so for one holding, and for several accounts', async () => {
    const one = await after(console_('ZZ1234', ['WIPRO']), kite(['TATASTEEL']));
    assert.deepStrictEqual(one.says(), { gone: `It is ${NOT_AMONG} WIPRO.`, warning: `It is in …1234, and ${UNSAID}. If it is another one, ${CHOOSE}` });
    const second = await after(console_('ZZ1111', ['TATASTEEL', 'WIPRO']), console_('ZZ2222', ['TATASTEEL', 'INFY', 'SBIN']));
    await second.h.act({ action: 'mode', mode: 'add' });
    await second.h.clickImport();
    const both = await reviewing(second.h.store.list(), kite(['TATASTEEL']));
    const { gone, warning } = buildImportModel(both.session, { hideAmounts: false }).review!.modes[0];
    assert.deepStrictEqual([gone, warning], [
      `4 of them are ${NOT_AMONG} WIPRO, TATASTEEL (1 of 2), INFY and SBIN.`,
      `5 of them are in different accounts: 2 in …1111 and 3 in …2222. ${UNSAID[0].toUpperCase()}${UNSAID.slice(1)}, and replacing removes all of them.`,
    ]);
  });

  it('says that holdings had no account name only when one of them is not among the rows', async () => {
    const { h, says } = await after(kite(['TATASTEEL', 'WIPRO']), console_('ZZ1234', ['TATASTEEL', 'INFY']));
    assert.deepStrictEqual(says(), { gone: `2 of them were imported without an account name. 1 of them is ${NOT_AMONG} WIPRO.`, warning: undefined });
    const same = await after(kite(['TATASTEEL']), console_('ZZ1234', ['TATASTEEL', 'INFY']));
    assert.deepStrictEqual(same.says(), { gone: '', warning: undefined });
    await h.act({ action: 'allRows', on: false });
    assert.deepStrictEqual(says(), { gone: `2 of them were imported without an account name. 2 of them are ${NOT_AMONG} TATASTEEL and WIPRO.`, warning: undefined });
  });

  it('does not advise keeping everything when that would add the same account twice', async () => {
    const two = await after(console_('ZZ1111', ['TATASTEEL', 'WIPRO']), console_('ZZ2222', ['INFY', 'SBIN']));
    await two.h.act({ action: 'mode', mode: 'add' });
    await two.h.clickImport();
    const again = await reviewing(two.h.store.list(), console_('ZZ1111', ['TATASTEEL', 'WIPRO']));
    assert.strictEqual(
      buildImportModel(again.session, { hideAmounts: false }).review!.modes[0].warning,
      `2 of them are in …2222 and will be gone. This file does not seem to have that account. If you still need them, import that account's file afterwards and ${CHOOSE}`,
    );
  });

  it('judges by all rows of the file, not by the ticked ones', async () => {
    const { h, says } = await after(console_('ZZ1111', ['WIPRO']), console_('ZZ2222', ['TATASTEEL']));
    const warning = `It is in …1111 and will be gone. This file does not seem to have that account. To keep it, ${CHOOSE}`;
    assert.strictEqual(says().warning, warning);
    await h.act({ action: 'allRows', on: false });
    assert.strictEqual(says().warning, warning);
  });
});

describe('ImportSession: Undo', () => {
  async function imported(): Promise<SessionHarness> {
    const h = await reviewing(HELD());
    await h.clickImport();
    return h;
  }
  const answer = async (h: SessionHarness, i: number, clicked: boolean) => {
    h.dialogs.messages[i].answer(clicked);
    await settle();
  };
  const texts = (h: SessionHarness) => h.dialogs.messages.slice(1).map((m) => [m.text, m.button]);

  it('puts back the list from before', async () => {
    const h = await imported();
    await answer(h, 0, true);
    assert.deepStrictEqual(h.store.list().map((x) => x.id), ['h1', 'f1', 'f2', 's1', 'h2']);
    assert.deepStrictEqual(texts(h), [['The import was undone.', undefined]]);
  });

  it('does nothing when the message is dismissed', async () => {
    const h = await imported();
    await answer(h, 0, false);
    assert.deepStrictEqual([ids(h).includes('AAPL@Fidelity'), texts(h)], [true, []]);
  });

  it('refuses when the holdings have changed since', async () => {
    const h = await imported();
    await h.store.add({ symbol: 'PEP', market: 'US', quantity: 1, buyPrice: 1 });
    await answer(h, 0, true);
    assert.deepStrictEqual(texts(h), [['Your holdings have changed since the import, so it cannot be undone.', undefined]]);
    assert.ok(ids(h).includes('PEP') && ids(h).includes('AAPL@Fidelity'));
  });

  it('can be tried again when it fails', async () => {
    const h = await imported();
    const update = h.memento.update.bind(h.memento);
    h.memento.update = async () => Promise.reject(new Error('disk full'));
    const list = h.store.list.bind(h.store);
    await answer(h, 0, true);
    assert.deepStrictEqual(texts(h), [['The import could not be undone. Try again.', 'Undo']]);
    h.memento.update = update;
    await answer(h, 1, true);
    assert.deepStrictEqual(list().map((x) => x.id), ['h1', 'f1', 'f2', 's1', 'h2']);
    assert.strictEqual(h.dialogs.messages[2].text, 'The import was undone.');
  });
});

describe('ImportSession: when something in it fails', () => {
  const rejections: unknown[] = [];
  const onRejection = (e: unknown) => void rejections.push(e);
  let others: NodeJS.UnhandledRejectionListener[];
  beforeEach(() => {
    rejections.length = 0;
    others = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', onRejection);
  });
  afterEach(() => {
    process.removeAllListeners('unhandledRejection');
    others.forEach((listener) => process.on('unhandledRejection', listener));
  });
  const calm = async () => {
    await new Promise((done) => setTimeout(done, 5));
    assert.deepStrictEqual(rejections, []);
  };
  const FAILED = 'The symbols could not be checked. Try again.';

  /** A store whose list() throws while `broken` is true. */
  function failing(h: SessionHarness): (on: boolean) => void {
    const list = h.store.list.bind(h.store);
    let broken = false;
    h.store.list = () => {
      if (broken) throw new Error('broken');
      return list();
    };
    return (on) => (broken = on);
  }

  it('goes back to the start when the review cannot be built', async () => {
    const h = sessionHarness();
    failing(h)(true);
    await h.choose(TWO());
    assert.deepStrictEqual([h.step(), errorOf(h)], ['start', FAILED]);
    await calm();
  });

  it('goes back to the columns, with the choices, when the review cannot be built', async () => {
    const h = await matching();
    failing(h)(true);
    await h.act({ action: 'continue' });
    assert.deepStrictEqual([h.step(), errorOf(h), mapping(h).broker], ['columns', FAILED, 'My broker']);
    await calm();
  });

  it('does the same when nothing has to be looked up', async () => {
    const h = sessionHarness();
    failing(h)(true);
    await h.choose(fidelityFile([['Individual', 'SPAXX**', 1, 1]]));
    assert.deepStrictEqual([h.step(), errorOf(h)], ['start', FAILED]);
    await calm();
  });

  it('goes back to the review when checking again fails at the end', async () => {
    const h = sessionHarness();
    h.lookups.offline = true;
    await h.choose(TWO());
    const fail = failing(h);
    fail(true);
    await h.act({ action: 'checkAgain' });
    assert.deepStrictEqual([h.step(), errorOf(h)], ['review', FAILED]);
    await calm();
  });

  it('goes back too when the review cannot be shown', async () => {
    let session!: ImportSession;
    const { store, lookups, dialogs } = sessionHarness();
    const shown: string[] = [];
    session = new ImportSession(
      { store, lookups, dialogs },
      {
        onChange: () => {
          if (session.state.step === 'review') throw new Error('cannot be drawn');
          shown.push(session.state.step);
        },
        onEnd: () => undefined,
      },
    );
    dialogs.files.push(TWO());
    session.act({ action: 'choose' });
    await settle();
    assert.deepStrictEqual([session.state.step, (session.state as { error?: string }).error, shown.at(-1)], ['start', FAILED, 'start']);
    await calm();
  });

  it('still offers Undo when leaving the screen fails after the import', async () => {
    const { store, lookups, dialogs } = sessionHarness();
    const session = new ImportSession(
      { store, lookups, dialogs },
      {
        onChange: () => undefined,
        onEnd: () => {
          throw new Error('no view');
        },
      },
    );
    dialogs.files.push(TWO());
    session.act({ action: 'choose' });
    await settle();
    session.act({ action: 'import', rev: session.rev });
    await settle();
    assert.deepStrictEqual([store.list().length, dialogs.messages.map((m) => m.button)], [2, ['Undo']]);
    await calm();
  });

  it('swallows a message that cannot be shown', async () => {
    const h = sessionHarness();
    h.dialogs.notify = async () => Promise.reject(new Error('no window'));
    await h.choose(TWO());
    await h.clickImport();
    assert.deepStrictEqual([h.ends, h.store.list().length], [['stocks'], 2]);
    await calm();
  });
});
