/**
 * Importing holdings from a broker file, in the real editor: real files, the real webview (clicked through
 * WebviewDriver), the real store and real price lookups. The native dialogs cannot be clicked in a test, so the three
 * methods of api.dialogs (pickFile, confirm and notify) are replaced: the file dialog, the question before deleting and
 * the messages of importDialogs() are not covered here, only what happens before and after them.
 * Account numbers and persons are invented.
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isDeepStrictEqual } from 'util';
import * as vscode from 'vscode';
import type { ImportDeps, PickedFile } from '../../../src/import/session';
import type { ImportModel } from '../../../src/panel/importModel';
import type { ToWebview } from '../../../src/panel/protocol';
import { HOLDINGS_KEY, KeyValueStore } from '../../../src/portfolio/store';
import type { StonksTestApi } from '../../../src/testApi';
import { FIDELITY_HEADER, SAMPLES } from '../../importSamples';
import { buildXlsx } from '../../xlsxBuilder';
import { WebviewDriver } from './webviewDriver';

const EXTENSION_ID = 'venkateshkamat.stonks-watch';
const NETWORK_TIMEOUT = 60_000;
/** Cursor now and then takes about 30 seconds to load a new webview, so waits on the panel get this long. */
const PANEL_TIMEOUT = 60_000;
/** A day, so that the periodic refresh cannot be what brings the quotes of holdings just imported. */
const NO_PERIODIC_REFRESH = 86_400;

/** What the test needs of the panel beyond its public side: the messages it posts, its webview and its lookups. */
interface PanelInternals {
  post(message: ToWebview): void;
  panel?: vscode.WebviewPanel;
  importDeps: ImportDeps;
}

interface Asked {
  text: string;
  detail?: string;
  button?: string;
  answer(clicked: boolean): void;
}

let api: StonksTestApi;
let internals: PanelInternals;
let folder: string;
let driver: WebviewDriver | undefined;
/** Everything posted to the webview since the test began. */
let posted: ToWebview[] = [];
/** The questions and messages the import showed. */
let questions: Asked[] = [];
let messages: Asked[] = [];

async function waitFor<T>(what: string, fn: () => T | undefined | false | Promise<T | undefined | false>, timeoutMs = PANEL_TIMEOUT): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${what}. Import screen: ${JSON.stringify(screen()).slice(0, 600)}; webview errors: ${api.panel.diagnostics.errors.join(' | ') || '(none)'}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** The import screen the webview was sent last: null when there is no import, undefined before the first one. */
function screen(): ImportModel | null | undefined {
  for (let i = posted.length - 1; i >= 0; i--) {
    const m = posted[i];
    if (m.type === 'import') return m.model;
  }
  return undefined;
}

const step = (name: ImportModel['step'], timeoutMs?: number): Promise<ImportModel> =>
  waitFor(
    `the import screen "${name}", sent and drawn`,
    () => {
      const m = screen();
      return m && m.step === name && api.panel.diagnostics.importStep === name ? m : undefined;
    },
    timeoutMs,
  );

const importOver = (): Promise<unknown> => waitFor('the import screen to be gone', () => screen() === null && api.panel.diagnostics.importStep === '');

function write(name: string, bytes: Uint8Array | string): string {
  const file = path.join(folder, name);
  fs.writeFileSync(file, bytes);
  return file;
}

/** Stands in for the file dialog, and reads the chosen file as importDialogs().pickFile does. */
function chooses(file: string): void {
  api.dialogs.pickFile = async (): Promise<PickedFile> => {
    const uri = vscode.Uri.file(file);
    const { size } = await vscode.workspace.fs.stat(uri);
    return { name: uri.path.slice(uri.path.lastIndexOf('/') + 1), size, read: async () => vscode.workspace.fs.readFile(uri) };
  };
}

async function attachDriver(): Promise<WebviewDriver> {
  driver?.dispose();
  driver = await WebviewDriver.attach(internals.panel!.webview);
  return driver;
}

/** Runs the command, waits for the screen the import begins with and attaches the driver to that webview. */
async function openImport(): Promise<WebviewDriver> {
  await vscode.commands.executeCommand('stonks.importHoldings');
  await step('start');
  const d = await attachDriver();
  await waitFor('the start screen after the reload', async () => (await d.read('.import [data-key="choose"]')).length === 1);
  return d;
}

/** Clicks "Choose file" (or "Choose another file") and waits for the screen that follows. */
async function choose(file: string, then: ImportModel['step']): Promise<ImportModel> {
  chooses(file);
  await driver!.click('.import [data-key="choose"]');
  return step(then, NETWORK_TIMEOUT);
}

/** The buttons of the webview are only there once it has drawn what it was sent. */
async function button(key: string, label?: string): Promise<string> {
  const selector = `.import [data-key="${key}"]`;
  await waitFor(`the button "${label ?? key}", enabled`, async () => (await driver!.read(selector)).some((b) => !b.disabled && (label === undefined || b.text === label)));
  return selector;
}

const press = async (key: string, label?: string): Promise<unknown> => driver!.click(await button(key, label));

async function nextMessage(): Promise<Asked> {
  const n = messages.length;
  return waitFor('a message from the import', () => messages[n]);
}

/** A Fidelity positions file. Each position: account number, account name, symbol, description, quantity, price paid. */
type Position = [string, string, string, string, number, number];

function fidelity(name: string, positions: Position[]): string {
  const rows = positions.map(([number, account, symbol, description, quantity, price]) =>
    [number, account, symbol, description, quantity, '$1.00', '+$0.00', '$1.00', '+$0.00', '0%', '+$0.00', '0%', '1%', `$${quantity * price}.00`, `$${price}.00`, 'Cash'].join(','),
  );
  return write(name, [FIDELITY_HEADER, ...rows].join('\r\n'));
}

const FIRST = 'X77001234';
const SECOND = '770067890';
const APPLE: Position = [FIRST, 'Individual', 'AAPL', 'APPLE INC', 10, 150];
const MICROSOFT: Position = [FIRST, 'Individual', 'MSFT', 'MICROSOFT CORP', 4, 300];
const APPLE_ROTH: Position = [SECOND, 'ROTH IRA', 'AAPL', 'APPLE INC', 3, 170];
const POSITIONS = [APPLE, MICROSOFT, APPLE_ROTH];

/** The stored holdings without their random ids. */
const held = () =>
  api.store
    .list()
    .map(({ id: _id, ...h }) => h)
    .sort((a, b) => `${a.symbol}${a.source?.account}`.localeCompare(`${b.symbol}${b.source?.account}`));

/** The list exactly as it is in the editor's storage, without what list() tidies up. */
const stored = (): unknown => (api.store as unknown as { storage: KeyValueStore }).storage.get(HOLDINGS_KEY, []);

/**
 * That `read` comes to give `expected`. For a moment after a write the editor can hand back an older value of its
 * storage (HoldingsStore.list() hides that for half a second), so one look is not enough.
 */
async function settles(read: () => unknown, expected: unknown, message?: string): Promise<void> {
  try {
    await waitFor(message ?? 'the stored holdings', () => isDeepStrictEqual(read(), expected), 5_000);
  } catch {
    assert.deepStrictEqual(read(), expected, message);
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * That `read` still gives `expected` after the import has had time to do what it must not. A save would be there by
 * then, and an older value that the editor hands back just after a write (see settles) would be gone.
 */
async function unchanged(read: () => unknown, expected: unknown, message?: string): Promise<void> {
  await pause(1_000);
  assert.deepStrictEqual(read(), expected, message);
}

/** That what matches `selector` is there and a person can see it. */
const seen = (selector: string): Promise<unknown> =>
  waitFor(`${selector}, visible`, async () => {
    const found = await driver!.read(selector);
    return found.length > 0 && found.every((el) => el.visible);
  });

/** The controller forgets every quote it has, also those from earlier tests and runs: what shows next is fetched anew. */
function forgetQuotes(): void {
  (api.controller as unknown as { entries: Map<string, unknown> }).entries.clear();
  fs.rmSync(path.join(api.cacheDir, 'quotes.json'), { force: true });
}

async function setRefreshInterval(seconds: number | undefined): Promise<void> {
  await vscode.workspace.getConfiguration('stonks').update('refreshIntervalSeconds', seconds, vscode.ConfigurationTarget.Global);
  await waitFor('the refresh interval to be in effect', () => api.controller.currentRefreshIntervalSeconds === (seconds ?? 60));
}

/**
 * The window getting the focus refreshes too, whenever that happens to be. Switched off for this suite, or it could
 * bring the quotes in the place of the refresh after an import.
 */
function ignoreFocus(on: boolean): void {
  const controller = api.controller as unknown as { onFocusChanged?: () => void };
  if (on) controller.onFocusChanged = () => undefined;
  else delete controller.onFocusChanged;
}

/** No account number of `secrets` in what is stored, cached or was sent to the webview. */
function assertNoSecrets(secrets: string[]): void {
  const quotes = path.join(api.cacheDir, 'quotes.json');
  const places = { storage: JSON.stringify(stored()), webview: JSON.stringify(posted), quoteCache: fs.existsSync(quotes) ? fs.readFileSync(quotes, 'utf8') : '' };
  for (const secret of secrets) {
    for (const [place, text] of Object.entries(places)) assert.ok(!text.includes(secret), `${secret} is in ${place}`);
  }
}

function assertHealthy(): void {
  const d = api.panel.diagnostics;
  assert.deepStrictEqual(d.errors, [], `webview reported errors: ${d.errors.join(' | ')}`);
  assert.deepStrictEqual(d.cspViolations, [], `CSP violations: ${d.cspViolations.join(' | ')}`);
}

const quoted = () =>
  waitFor(
    'a price for every holding',
    () => {
      const rows = api.controller.snapshot.holdings;
      return rows.length === api.store.list().length && rows.every((r) => r.quote && r.quote.price > 0);
    },
    NETWORK_TIMEOUT,
  );

/** Imports the Fidelity file with all three positions, and leaves the message about it unanswered. */
async function importThree(): Promise<Asked> {
  await openImport();
  await choose(fidelity('three.csv', POSITIONS), 'review');
  const n = messages.length;
  await press('import', 'Import 3 holdings');
  await importOver();
  return waitFor('the message about the import', () => messages[n]);
}

async function clearHoldings(): Promise<void> {
  for (const h of api.store.list()) await api.store.remove(h.id);
}

/** Closes the panel and leaves the view, the holdings and the dialogs as the other tests expect them. */
async function reset(dialogs: StonksTestApi['dialogs'], lookups: ImportDeps['lookups']): Promise<void> {
  driver?.dispose();
  driver = undefined;
  Object.assign(api.dialogs, dialogs);
  Object.assign(internals.importDeps.lookups, lookups);
  for (const asked of [...questions, ...messages]) asked.answer(false);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await waitFor('the panel to be closed', () => !api.panel.isOpen);
  if (api.panel.view !== 'stocks') {
    // Changed with the panel open: without one, the watch-list of the view would stay on.
    await vscode.commands.executeCommand('stonks.openPortfolio');
    await api.panel.setView('stocks');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await waitFor('the panel to be closed again', () => !api.panel.isOpen);
  }
  await clearHoldings();
}

describe(`Importing holdings in ${process.env.STONKS_IT_TARGET ?? 'editor'} ${vscode.version}`, function () {
  this.timeout(4 * PANEL_TIMEOUT);
  let dialogs: StonksTestApi['dialogs'];
  let lookups: ImportDeps['lookups'];

  before(async () => {
    const extension = vscode.extensions.getExtension<StonksTestApi | undefined>(EXTENSION_ID)!;
    api = (await extension.activate())!;
    assert.ok(api, 'activate() returned no test API');
    internals = api.panel as unknown as PanelInternals;
    dialogs = { ...api.dialogs };
    lookups = { ...internals.importDeps.lookups };
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stonks-import-'));
    await reset(dialogs, lookups);
    await setRefreshInterval(NO_PERIODIC_REFRESH);
    ignoreFocus(true);
  });

  beforeEach(() => {
    posted = [];
    questions = [];
    messages = [];
    const post = Object.getPrototypeOf(internals).post as PanelInternals['post'];
    internals.post = (message) => {
      posted.push(JSON.parse(JSON.stringify(message)));
      post.call(internals, message);
    };
    api.dialogs.pickFile = async () => assert.fail('this test did not choose a file');
    api.dialogs.confirm = (text, detail, label) => new Promise((answer) => questions.push({ text, detail, button: label, answer }));
    api.dialogs.notify = (text, label) => new Promise((answer) => messages.push({ text, button: label, answer }));
  });

  afterEach(async () => {
    delete (internals as Partial<PanelInternals>).post;
    await reset(dialogs, lookups);
  });

  after(async () => {
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
    ignoreFocus(false);
    await setRefreshInterval(undefined);
  });

  it('the Import Holdings command opens the panel on the import screen, and import.js and import.css load under the real CSP', async () => {
    const contributed: Array<{ command: string; title: string; category: string }> = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.contributes.commands;
    const command = contributed.find((c) => c.command === 'stonks.importHoldings');
    assert.deepStrictEqual(command && [command.category, command.title], ['Stonks', 'Import Holdings']);
    assert.ok((await vscode.commands.getCommands(true)).includes('stonks.importHoldings'), 'not registered');
    assert.strictEqual(api.panel.isOpen, false);

    await vscode.commands.executeCommand('stonks.importHoldings');
    await waitFor('an open panel', () => api.panel.isOpen);
    await step('start');
    // The page as the extension made it, before the driver is in it.
    assertHealthy();

    // Attaching reloads the webview. What the extension knows about its health is from before, so listen for the new one.
    const fromWebview: Array<{ type: string; importStep?: string }> = [];
    const listening = internals.panel!.webview.onDidReceiveMessage((m) => fromWebview.push(m));
    const d = await attachDriver();
    await waitFor('the start screen after the reload', async () => (await d.read('.import [data-key="choose"]')).length === 1);
    await seen('.import #import-title');
    await seen('.import [data-key="choose"]');
    assert.deepStrictEqual(await d.texts('.import #import-title'), ['Import holdings']);
    assert.strictEqual((await d.read('.import-brokers li')).length, 15, 'the list of brokers');
    assert.strictEqual((await d.scripts()).importScript, 'object', 'import.js did not load');
    const css = await d.stylesheet('import.css', '.import');
    assert.ok(css.loaded && css.changed > 0, `import.css is not in effect: ${JSON.stringify(css)}`);
    await waitFor('the health report of the reloaded webview', () => {
      const ready = fromWebview.findIndex((m) => m.type === 'ready');
      return ready >= 0 && fromWebview.slice(ready).some((m) => m.type === 'diag' && m.importStep === 'start');
    });
    listening.dispose();
    assertHealthy();
  });

  it('a Fidelity file with two accounts: reviewed, imported one row per account, no full account number anywhere, then priced', async () => {
    await vscode.commands.executeCommand('stonks.openPortfolio');
    await waitFor('webview ready', () => api.panel.diagnostics.ready);
    const d = await attachDriver();
    await waitFor('the Import button in the top bar', async () => (await d.read('.toolbar .import-btn')).length === 1);
    await d.click('.toolbar .import-btn');
    await step('start');

    const review = await choose(fidelity('two-accounts.csv', POSITIONS), 'review');
    assert.strictEqual(review.title, '3 holdings from Fidelity');
    assert.deepStrictEqual(review.review!.rows.map((r) => r.label), ['US:AAPL (…1234 Individual)', 'US:MSFT (…1234 Individual)', 'US:AAPL (…7890 ROTH IRA)']);
    assert.deepStrictEqual(review.review!.attention, [], 'every symbol was checked and has the expected name');
    assert.deepStrictEqual(review.review!.modes, [], 'nothing to choose without earlier holdings');
    await waitFor('three rows on screen', async () => (await d.read('.import-rows tbody tr:not(.error-row)')).length === 3);
    await seen('.import .import-rows');
    await seen('.import-rows tbody tr');
    await unchanged(() => api.store.list(), [], 'nothing is saved before Import');

    // With nothing remembered, only the refresh after the import can bring the quotes (see before()).
    forgetQuotes();

    await press('import', 'Import 3 holdings');
    await importOver();
    await settles(held, [
      { symbol: 'AAPL', market: 'US', quantity: 10, buyPrice: 150, source: { broker: 'Fidelity', account: '…1234 Individual' } },
      { symbol: 'AAPL', market: 'US', quantity: 3, buyPrice: 170, source: { broker: 'Fidelity', account: '…7890 ROTH IRA' } },
      { symbol: 'MSFT', market: 'US', quantity: 4, buyPrice: 300, source: { broker: 'Fidelity', account: '…1234 Individual' } },
    ]);
    const message = await waitFor('the message about the import', () => messages[0]);
    assert.deepStrictEqual([message.text, message.button], ['Imported 3 holdings from Fidelity.', 'Undo']);

    await quoted();
    await waitFor('the holdings table', () => api.panel.diagnostics.view === 'stocks' && api.panel.diagnostics.holdingRows === 3);
    await waitFor('the account below each symbol', async () => (await d.texts('.cell-note')).join() === '…1234 Individual · Fidelity,…1234 Individual · Fidelity,…7890 ROTH IRA · Fidelity');
    assertNoSecrets([FIRST, SECOND, '77001234', '70067890']);
    assertHealthy();
  });

  it('the same file without one position replaces the earlier import and keeps the hand-typed holding; Undo restores everything', async () => {
    (await importThree()).answer(false);
    await api.store.add({ symbol: 'INFY', market: 'NSE', quantity: 2, buyPrice: 1400 });
    const before = stored();
    const file = fidelity('two.csv', [APPLE, APPLE_ROTH]);

    await openImport();
    const review = await choose(file, 'review');
    assert.deepStrictEqual(review.review!.modes.map((m) => m.value), ['replace-broker', 'replace-all', 'add']);
    assert.strictEqual(review.review!.mode, 'replace-broker');
    assert.strictEqual(review.review!.modes[0].label, 'Replace my 3 Fidelity holdings from earlier imports');
    assert.strictEqual(review.review!.modes[0].gone, '1 of them is not among the rows you import and will be gone: MSFT.');
    await button('import', 'Import 2 and replace 3');
    assert.strictEqual((await driver!.read('#import-mode-replace-broker'))[0].checked, true);
    await press('import', 'Import 2 and replace 3');
    await importOver();

    await settles(
      () => held().map((h) => `${h.symbol} ${h.quantity} ${h.source?.account ?? 'by hand'}`),
      ['AAPL 10 …1234 Individual', 'AAPL 3 …7890 ROTH IRA', 'INFY 2 by hand'],
    );
    const hand = (list: unknown) => (list as Array<{ symbol: string }>).find((h) => h.symbol === 'INFY');
    await settles(() => hand(stored()), hand(before), 'the hand-typed holding is untouched');
    const message = await waitFor('the message about the second import', () => messages[1]);
    assert.strictEqual(message.text, 'Imported 2 holdings from Fidelity and replaced 3.');

    const undone = nextMessage();
    message.answer(true);
    const said = await undone;
    assert.strictEqual(said.text, 'The import was undone.');
    await settles(stored, before, 'the same holdings, ids and order as before the import');
    await waitFor('the holdings table', () => api.panel.diagnostics.holdingRows === 4);

    // "Keep everything and add" with the same file leaves the old ones and the new ones.
    await openImport();
    await choose(file, 'review');
    await waitFor('the choice on screen', async () => (await driver!.read('#import-mode-add')).length === 1);
    await driver!.click('#import-mode-add');
    const next = nextMessage();
    await press('import', 'Import 2 holdings');
    await importOver();
    await settles(
      () => held().map((h) => `${h.symbol} ${h.quantity} ${h.source?.account ?? 'by hand'}`),
      ['AAPL 10 …1234 Individual', 'AAPL 10 …1234 Individual', 'AAPL 3 …7890 ROTH IRA', 'AAPL 3 …7890 ROTH IRA', 'INFY 2 by hand', 'MSFT 4 …1234 Individual'],
    );
    const added = await next;
    assert.strictEqual(added.text, 'Imported 2 holdings from Fidelity.');

    // Undo after another change is refused, and that change stays.
    await api.store.add({ symbol: 'RELIANCE', market: 'NSE', quantity: 1, buyPrice: 1250 });
    const changed = stored();
    const refused = nextMessage();
    added.answer(true);
    assert.strictEqual((await refused).text, 'Your holdings have changed since the import, so it cannot be undone.');
    await unchanged(stored, changed, 'a refused Undo changes nothing');
    assert.strictEqual(api.store.list().length, 7);
    assertHealthy();
  });

  it('"Delete all" asks with the number that goes; No changes nothing, Yes also deletes what was typed by hand, Undo restores', async () => {
    await api.store.add({ symbol: 'INFY', market: 'NSE', quantity: 2, buyPrice: 1400 });
    await api.store.add({ symbol: 'BTC', market: 'CRYPTO', quantity: 0.5, buyPrice: 20000 });
    await api.store.applyImport('add', 'Schwab', [{ symbol: 'MSFT', market: 'US', quantity: 1, buyPrice: 250 }]);
    const before = stored();
    const file = fidelity('delete-all.csv', POSITIONS);

    // Cancel on the review, and the import is given up: nothing is saved.
    await openImport();
    await choose(file, 'review');
    await press('cancel');
    await press('discard');
    await importOver();
    await unchanged(stored, before, 'Cancel saves nothing');
    assert.deepStrictEqual([messages, questions], [[], []]);

    await openImport();
    const review = await choose(file, 'review');
    assert.strictEqual(review.review!.modes[1].label, 'Delete all 3 holdings, including the 2 I added by hand');
    await waitFor('the choice on screen', async () => (await driver!.read('#import-mode-replace-all')).length === 1);
    await driver!.click('#import-mode-replace-all');
    await press('import', 'Import 3 and delete all 3');

    const first = await waitFor('the question', () => questions[0]);
    assert.strictEqual(first.text, 'Delete all 3 holdings and import 3 from Fidelity?');
    assert.strictEqual(first.detail, 'This includes 2 holdings you added by hand.');
    assert.strictEqual(first.button, 'Delete and import');
    await unchanged(stored, before, 'nothing changes while the question is open');
    first.answer(false);
    await waitFor('the review to be usable again', () => screen()?.review?.saving === false);
    await unchanged(stored, before, 'No changes nothing');
    assert.deepStrictEqual(messages, []);

    await press('import', 'Import 3 and delete all 3');
    const second = await waitFor('the question again', () => questions[1]);
    second.answer(true);
    await importOver();
    await settles(() => held().map((h) => h.source?.broker), ['Fidelity', 'Fidelity', 'Fidelity'], 'only the imported ones are left');
    const message = await waitFor('the message about the import', () => messages[0]);
    assert.strictEqual(message.text, 'Imported 3 holdings from Fidelity and deleted 3.');

    const undone = nextMessage();
    message.answer(true);
    assert.strictEqual((await undone).text, 'The import was undone.');
    await settles(stored, before);
    assertHealthy();
  });

  it('a Groww .xlsx file, which names stocks by ISIN only, is resolved to NSE symbols and imported', async () => {
    const file = write(
      'Stocks_Holdings_Statement_9900054321_2026-01-15.xlsx',
      buildXlsx([
        {
          name: 'Sheet1',
          rows: [
            ['Name', 'Invented Person'],
            ['Unique Client Code', '9900054321'],
            ['Holdings statement for stocks as on 15-01-2026'],
            ['Stock Name', 'ISIN', 'Quantity', 'Average buy price', 'Buy value', 'Closing price', 'Closing value', 'Unrealised P&L'],
            ['INFOSYS LIMITED', 'INE009A01021', 30, 1400, 42000, 1600, 48000, 6000],
            ['RELIANCE INDUSTRIES LTD', 'INE002A01018', 12, 1250, 15000, 1300, 15600, 600],
          ],
        },
      ]),
    );
    await openImport();
    const review = await choose(file, 'review');
    assert.strictEqual(review.title, '2 holdings from Groww', `left out: ${JSON.stringify(review.review?.leftOut)}`);
    assert.strictEqual(review.intro, 'Read from an Excel file. Nothing is saved until you choose Import.');
    await press('import', 'Import 2 holdings');
    await importOver();
    await settles(held, [
      { symbol: 'INFY', market: 'NSE', quantity: 30, buyPrice: 1400, source: { broker: 'Groww', account: '…4321' } },
      { symbol: 'RELIANCE', market: 'NSE', quantity: 12, buyPrice: 1250, source: { broker: 'Groww', account: '…4321' } },
    ]);
    await quoted();
    await waitFor('the holdings table', () => api.panel.diagnostics.holdingRows === 2);
    // The client code above the table names the account, by its last digits.
    await waitFor('the account below each symbol', async () => (await driver!.texts('.cell-note')).join() === '…4321 · Groww,…4321 · Groww');
    assertNoSecrets(['9900054321', 'Invented Person']);
    assertHealthy();
  });

  it('a table no broker format knows: the columns are chosen on screen, then the ticked rows are imported with their dates', async () => {
    const file = write('mine.csv', ['Ref,Thing,How many,Unit money,Got on', 'a1,AAPL,5,150.25,2024-03-05', 'a2,MSFT,2,310,2023-11-20', 'a3,KO,1,60,2022-01-10'].join('\n'));
    await openImport();
    const columns = await choose(file, 'columns');
    assert.strictEqual(columns.title, 'Match the columns');
    await waitFor('the form', async () => (await driver!.read('#import-broker')).length === 1);
    if (columns.columns!.headerRow) await driver!.set('#import-headerRow', '0');
    await waitFor('the titles of the file as choices', async () => (await driver!.texts('#import-symbol option')).includes('Thing'));
    await driver!.set('#import-symbol', '1');
    await driver!.set('#import-quantity', '2');
    await driver!.set('#import-price', '3');
    await driver!.set('#import-date', '4');
    await driver!.set('#import-market', 'US');
    await driver!.set('#import-broker', 'Invented Broker');
    await press('continue');

    const review = await step('review', NETWORK_TIMEOUT);
    assert.strictEqual(review.title, '3 holdings from Invented Broker');
    // KO is unticked.
    await button('import', 'Import 3 holdings');
    await driver!.click('.import [data-key="row-2"]');
    await press('import', 'Import 2 holdings');
    await importOver();
    await settles(held, [
      { symbol: 'AAPL', market: 'US', quantity: 5, buyPrice: 150.25, buyDate: '2024-03-05', source: { broker: 'Invented Broker' } },
      { symbol: 'MSFT', market: 'US', quantity: 2, buyPrice: 310, buyDate: '2023-11-20', source: { broker: 'Invented Broker' } },
    ]);
    assertHealthy();
  });

  it('a Vanguard file is refused with the reason, and a broken .xlsx file gives an error; nothing is saved', async () => {
    await api.store.add({ symbol: 'INFY', market: 'NSE', quantity: 2, buyPrice: 1400 });
    const before = stored();
    await openImport();

    const refused = await choose(write(SAMPLES.vanguard.fileName, SAMPLES.vanguard.bytes), 'unsupported');
    assert.strictEqual(refused.title, 'This file cannot be imported');
    assert.strictEqual(refused.intro, 'Vanguard leaves the purchase price out of its file, so these holdings cannot be imported.');
    await waitFor('the reason on screen', async () => (await driver!.texts('.import-intro')).includes(refused.intro));

    // Random bytes, the same on every run.
    let seed = 7;
    const noise = Uint8Array.from({ length: 4096 }, () => (seed = (seed * 48271) % 0x7fffffff) >> 8);
    const zipStart = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, ...noise]);
    const broken: Array<[string, Uint8Array, RegExp]> = [
      ['noise.xlsx', noise, /^This file is not a CSV or Excel file\./],
      ['cut-off.xlsx', zipStart, /Excel|\.xlsx|could not be read/],
    ];
    for (const [name, bytes, expected] of broken) {
      posted = [];
      chooses(write(name, bytes));
      // The first of the two is chosen on the screen of the Vanguard file, the second on the screen of the first error.
      await press('choose');
      const failed = await step('start');
      assert.match(failed.error ?? '', expected, name);
      await waitFor('the error on screen', async () => (await driver!.texts('#import-error')).includes(failed.error!));
      await seen('.import #import-error');
    }
    await unchanged(stored, before);
    assert.deepStrictEqual(messages, []);
    assertHealthy();
  });

  it('closing the panel in the middle of an import (review, file dialog, symbol check, delete question) saves nothing, and the next import starts clean', async () => {
    await api.store.add({ symbol: 'INFY', market: 'NSE', quantity: 2, buyPrice: 1400 });
    const before = stored();
    const file = fidelity('closing.csv', POSITIONS);
    const close = async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await waitFor('the panel to be closed', () => !api.panel.isOpen);
    };
    const startsClean = async () => {
      posted = [];
      await openImport();
      const start = screen()!;
      assert.deepStrictEqual([start.step, start.error, start.leaving, start.reading], ['start', undefined, false, false]);
    };

    await openImport();
    await choose(file, 'review');
    await close();
    await unchanged(stored, before, 'closed on the review');

    // The file dialog is still open when the panel goes; the file it returns afterwards is ignored.
    await startsClean();
    chooses(file);
    const picked = await api.dialogs.pickFile();
    let pick!: (chosen: PickedFile | undefined) => void;
    let asked = false;
    let read = false;
    api.dialogs.pickFile = () => new Promise((resolve) => ((asked = true), (pick = resolve)));
    await driver!.click('.import [data-key="choose"]');
    await waitFor('the dialog to be asked for', () => asked);
    await close();
    pick({ ...picked!, read: () => ((read = true), picked!.read()) });
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(read, false, 'a file chosen after closing is not even read');

    // The symbols are being checked: the lookups are held back until the panel is gone. There are more symbols than are
    // looked up at once, so some lookups have not started yet.
    const many = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'NVDA', 'KO', 'PEP', 'TSLA'];
    const long = fidelity('many.csv', many.map((symbol): Position => [FIRST, 'Individual', symbol, symbol, 1, 10]));
    await startsClean();
    const heldBack: Array<() => void> = [];
    const answers: Array<Promise<unknown>> = [];
    internals.importDeps.lookups.quote = (ref) =>
      new Promise((resolve) =>
        heldBack.push(() => {
          const answer = lookups.quote(ref);
          answers.push(answer);
          resolve(answer);
        }),
      );
    chooses(long);
    await driver!.click('.import [data-key="choose"]');
    await step('checking');
    await waitFor('the first lookups to be under way', () => heldBack.length >= 4);
    await pause(200);
    const underWay = heldBack.length;
    assert.ok(underWay < many.length, `all ${underWay} lookups started at once`);
    await close();
    heldBack.slice(0, underWay).forEach((release) => release());
    await Promise.allSettled(answers);
    await pause(1_000);
    assert.strictEqual(heldBack.length, underWay, 'a lookup was started after the panel was closed');
    Object.assign(internals.importDeps.lookups, lookups);
    await unchanged(stored, before, 'closed during the check');

    // The question before deleting everything is still open when the panel goes; Yes afterwards deletes nothing.
    await startsClean();
    await choose(file, 'review');
    await waitFor('the choice on screen', async () => (await driver!.read('#import-mode-replace-all')).length === 1);
    await driver!.click('#import-mode-replace-all');
    await press('import', 'Import 3 and delete 1');
    const question = await waitFor('the question', () => questions[0]);
    await close();
    question.answer(true);

    // And an import after all of that works from the start.
    await startsClean();
    await choose(file, 'review');
    await unchanged(stored, before, 'nothing was saved by any of the closed imports');
    assert.deepStrictEqual(messages, []);
    await press('import', 'Import 3 holdings');
    await importOver();
    await settles(() => api.store.list().length, 4);
    assertHealthy();
  });
});
