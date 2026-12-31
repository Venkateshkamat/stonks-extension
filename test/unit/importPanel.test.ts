import * as assert from 'assert';
import { ImportAction, PickedFile } from '../../src/import/session';
import { Holding } from '../../src/types';
import { deferred, FakeDialogs, FakeLookups, fidelityFile, held, picked } from '../importSetup';
import { SAMPLES } from '../importSamples';
import { HarnessOptions, panelHarness } from '../panelHarness';
import { settle } from '../visualsHelpers';

const HELD: Holding[] = [held('h', 'KO'), held('f', 'NVDA', 'Fidelity', 'Individual')];
const TWO = () => fidelityFile([['Individual', 'AAPL', 2, 100], ['ROTH IRA', 'MSFT', 3, 200]]);

type Harness = ReturnType<typeof panelHarness>;

describe('PortfolioPanel: import', () => {
  let h: Harness;
  let dialogs: FakeDialogs;
  let lookups: FakeLookups;
  afterEach(() => h.dispose());

  async function open(opts: Partial<HarnessOptions> = {}): Promise<Harness> {
    dialogs = new FakeDialogs();
    lookups = new FakeLookups();
    h = panelHarness({ holdings: HELD, visuals: [], dialogs, lookups, ...opts });
    await h.open();
    return h;
  }
  const act = (a: ImportAction) => h.send({ type: 'import', import: a });
  const posts = (type: 'import' | 'state') => h.posted.filter((m) => m.type === type).length;
  const step = () => h.importModel?.step;

  async function reviewing(file: PickedFile = TWO()): Promise<void> {
    await h.send({ type: 'startImport' });
    dialogs.files.push(file);
    await act({ action: 'choose' });
    assert.strictEqual(step(), 'review');
  }

  it('posts no import screen until the import is started, and ignores its messages', async () => {
    await open();
    await act({ action: 'choose' });
    assert.deepStrictEqual([h.importModel, posts('import'), dialogs.picks], [undefined, 0, 0]);
  });

  it('opens one import from the button and the command, and records its step', async () => {
    await open();
    await h.send({ type: 'startImport' });
    assert.strictEqual(step(), 'start');
    await reviewing();
    h.panel.startImport();
    await h.send({ type: 'startImport' });
    assert.strictEqual(step(), 'review', 'starting again does not start over');
    await h.send({ type: 'diag', importStep: 'review' });
    assert.strictEqual(h.panel.diagnostics.importStep, 'review');
  });

  it('opens the panel on the import screen when the command comes first', async () => {
    dialogs = new FakeDialogs();
    h = panelHarness({ holdings: HELD, dialogs });
    h.panel.startImport();
    assert.strictEqual(h.panel.isOpen, true);
    await h.send({ type: 'ready' });
    assert.strictEqual(step(), 'start');
    const order = h.posted.map((m) => m.type);
    assert.ok(order.lastIndexOf('import') < order.lastIndexOf('state'), 'a new webview gets the import before the portfolio');
  });

  it('shows the same screen with the same choices to a reloaded webview', async () => {
    await open();
    await reviewing();
    await act({ action: 'row', row: 0, on: false });
    await act({ action: 'mode', mode: 'add' });
    const before = h.importModel;
    const n = posts('import');
    await h.send({ type: 'ready' });
    assert.strictEqual(posts('import'), n + 1);
    assert.deepStrictEqual(h.importModel, before);
    assert.deepStrictEqual([before!.review!.mode, before!.review!.rows.map((r) => r.ticked)], ['add', [false, true]]);
  });

  it('does not post the screen again for a refresh of the quotes', async () => {
    await open();
    await reviewing();
    const n = posts('import');
    await h.refresh();
    await h.refresh();
    assert.strictEqual(posts('import'), n);
  });

  it('posts new numbers when the holdings change, and a new screen when amounts are hidden', async () => {
    await open();
    await reviewing();
    assert.strictEqual(h.importModel!.review!.button, 'Import 2 and replace 1');
    await h.store.add({ symbol: 'PEP', market: 'US', quantity: 1, buyPrice: 1 });
    await settle();
    assert.match(h.importModel!.review!.modes[1].label, /all 3 holdings/);
    assert.ok(h.importModel!.review!.notice);
    const screen = h.importModel!.screen;
    await h.controller.toggleHideAmounts();
    await settle();
    assert.notStrictEqual(h.importModel!.screen, screen);
    assert.ok(!h.importModel!.review!.columns.some((c) => c.label === 'Qty'));
  });

  it('leaves for another view at once where nothing is lost', async () => {
    await open();
    await h.send({ type: 'startImport' });
    await h.send({ type: 'setView', view: 'crypto' });
    assert.deepStrictEqual([h.importModel, h.panel.view], [null, 'crypto']);
  });

  it('asks before it leaves the review for another view', async () => {
    await open();
    await reviewing();
    await h.send({ type: 'setView', view: 'crypto' });
    assert.deepStrictEqual([step(), h.importModel!.leaving, h.panel.view], ['review', true, 'stocks']);
    await act({ action: 'keep' });
    assert.strictEqual(h.importModel!.leaving, false);
    await h.send({ type: 'setView', view: 'heatmap' });
    await act({ action: 'discard' });
    assert.deepStrictEqual([h.importModel, h.panel.view], [null, 'heatmap']);
  });

  it('posts nothing while hidden and the current screen when shown again', async () => {
    await open();
    await reviewing();
    await h.setVisible(false);
    const n = posts('import');
    await act({ action: 'mode', mode: 'add' });
    assert.strictEqual(posts('import'), n);
    await h.setVisible(true);
    assert.ok(posts('import') > n);
    assert.strictEqual(h.importModel!.review!.mode, 'add');
  });

  it('sends the import screen again when a hidden panel is shown, also when it did not change', async () => {
    await open();
    await reviewing();
    await h.setVisible(false);
    const n = posts('import');
    await h.setVisible(true);
    assert.strictEqual(posts('import'), n + 1);
  });

  it('closes the import screen even when the view cannot be switched', async () => {
    const rejections: unknown[] = [];
    const listeners = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', (e) => void rejections.push(e));
    try {
      await open();
      await h.send({ type: 'setView', view: 'heatmap' });
      await reviewing();
      (h.panel as unknown as { prefs: { setView(): Promise<void> } }).prefs.setView = () => Promise.reject(new Error('no storage'));
      await act({ action: 'import', rev: h.importModel!.rev });
      await new Promise((done) => setTimeout(done, 5));
      assert.deepStrictEqual([h.importModel, h.store.list().length, rejections], [null, 3, []]);
    } finally {
      process.removeAllListeners('unhandledRejection');
      listeners.forEach((listener) => process.on('unhandledRejection', listener));
    }
  });

  it('ends the import when the panel is closed, and stops looking symbols up', async () => {
    await open();
    await h.send({ type: 'startImport' });
    lookups.hold();
    dialogs.files.push(fidelityFile(['A', 'B', 'C', 'D', 'E', 'F'].map((s) => ['Individual', `ZZ${s}`, 1, 1])));
    await act({ action: 'choose' });
    assert.strictEqual(step(), 'checking');
    const asked = lookups.asked.length;
    await h.close();
    const n = h.posted.length;
    await lookups.release();
    assert.deepStrictEqual([lookups.asked.length, h.posted.length], [asked, n]);
    h.panel.show();
    await h.send({ type: 'ready' });
    assert.ok(!h.posted.slice(n).some((m) => m.type === 'import' && m.model !== null), 'the new panel has no import');
    await act({ action: 'choose' });
    assert.strictEqual(dialogs.picks, 1);
  });

  it('saves once, then shows the view that has the new holdings', async () => {
    await open();
    await h.send({ type: 'setView', view: 'heatmap' });
    await reviewing(picked(SAMPLES.coinbase.fileName, SAMPLES.coinbase.bytes));
    const rev = h.importModel!.rev;
    await act({ action: 'import', rev });
    await act({ action: 'import', rev });
    assert.deepStrictEqual([h.importModel, h.panel.view, h.store.list().length], [null, 'crypto', 4]);
    assert.strictEqual(dialogs.messages.length, 1);
    assert.strictEqual(h.model.view, 'crypto');
  });

  it('goes back to the view it came from when cancelled', async () => {
    await open();
    await h.send({ type: 'setView', view: 'heatmap' });
    await h.send({ type: 'startImport' });
    await act({ action: 'cancel' });
    assert.deepStrictEqual([h.importModel, h.panel.view], [null, 'heatmap']);
    await h.send({ type: 'startImport' });
    assert.strictEqual(step(), 'start', 'a new import starts from the start');
  });

  it('keeps the new import when an earlier one ends late', async () => {
    await open();
    const late = deferred<PickedFile | undefined>();
    await h.send({ type: 'startImport' });
    dialogs.files.push(late.promise);
    await act({ action: 'choose' });
    await act({ action: 'cancel' });
    await h.send({ type: 'startImport' });
    late.resolve(TWO());
    await settle();
    assert.strictEqual(step(), 'start');
  });
});
