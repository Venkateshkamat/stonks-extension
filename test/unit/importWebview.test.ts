/**
 * media/import.js and the hooks of media/panel.js, run over a fake DOM. The models come from a real session, and what
 * the page posts goes through the real validation back into it.
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { buildImportModel, ImportModel } from '../../src/panel/importModel';
import { buildPanelModel } from '../../src/panel/model';
import { PanelView } from '../../src/panel/views';
import { parseWebviewMessage } from '../../src/panel/protocol';
import { Holding } from '../../src/types';
import { FakeElement } from '../fakeDom';
import { fidelityFile, held, PLAIN, SessionHarness, sessionHarness, unknownFile } from '../importSetup';
import { hold, settle, snapshot } from '../visualsHelpers';

const media = path.join(__dirname, '..', '..', '..', 'media');
const read = (file: string) => fs.readFileSync(path.join(media, file), 'utf8');

/** The page with both scripts. `posted` is what they send to the extension. */
function page() {
  FakeElement.focused = null;
  const app = new FakeElement('div');
  const body = new FakeElement('body');
  const posted: Array<Record<string, any>> = [];
  const listeners = new Map<string, Array<(event?: unknown) => void>>();
  let hasFocus = true;
  const document = {
    body,
    getElementById: () => app,
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => Object.assign(new FakeElement('#text'), { text }),
    addEventListener: () => undefined,
    hasFocus: () => hasFocus,
    /** An element that is no longer on the page has lost the focus, as in a browser. */
    get activeElement() {
      return FakeElement.focused && app.contains(FakeElement.focused) ? FakeElement.focused : body;
    },
  };
  const visuals = { el: new FakeElement('div'), addButton: new FakeElement('button'), render: () => undefined, settle: () => undefined, drawn: () => [], hasSpark: () => false };
  const scrolls: number[][] = [];
  let board!: FakeElement;
  const window = {
    addEventListener: (type: string, listener: (event?: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    scrollTo: (x: number, y: number) => void scrolls.push([x, y]),
  } as Record<string, unknown>;
  const context = vm.createContext({
    document,
    window,
    acquireVsCodeApi: () => ({ postMessage: (m: unknown) => posted.push(JSON.parse(JSON.stringify(m))) }),
    // The chart lives on the board that visuals.js arranges.
    StonksVisuals: {
      create: (o: { board: FakeElement }) => {
        board = o.board;
        return visuals;
      },
    },
    MutationObserver: class {
      observe() {}
    },
  });
  vm.runInContext(read('import.js'), context);
  context.StonksImport = window.StonksImport;
  vm.runInContext(read('panel.js'), context);

  const fire = (type: string, event?: unknown) => listeners.get(type)?.forEach((listener) => listener(event));
  const all = (match: (e: FakeElement) => boolean) => app.all(match);
  const p = {
    app,
    body,
    posted,
    scrolls,
    board: () => board,
    all,
    send: (type: string, model: unknown) => fire('message', { data: JSON.parse(JSON.stringify({ type, model })) }),
    history: (chart: unknown) => fire('message', { data: JSON.parse(JSON.stringify({ type: 'history', chart })) }),
    documentFocus(on: boolean) {
      hasFocus = on;
      if (on) fire('focus');
    },
    focused: () => document.activeElement,
    key: (key: string): FakeElement => {
      const found = app.querySelector(`[data-key="${key}"]`);
      assert.ok(found, `no control ${key}`);
      return found;
    },
    byClass: (name: string) => all((e) => e.classList.contains(name)),
    heading: () => all((e) => e.getAttribute('id') === 'import-title')[0],
    button: (text: string) => all((e) => e.tag === 'button' && e.textContent === text)[0],
    fire: (element: FakeElement, type: string) => {
      const listener = element.listeners.get(type);
      assert.ok(listener, `nothing happens on ${type} of ${element.tag} ${element.textContent}`);
      listener();
    },
    click: (element: FakeElement) => p.fire(element, 'click'),
    /** The import actions posted since the last call. */
    actions: () => posted.splice(0).filter((m) => m.type === 'import').map((m) => m.import),
  };
  return p;
}

type Page = ReturnType<typeof page>;

const HOLDINGS: Holding[] = [held('f', 'NVDA', 'Fidelity', 'Individual'), held('h', 'KO')];
const portfolio = (view: PanelView = 'stocks', holdings: Holding[] = [hold('AAPL', 'US')], hideAmounts = false) => buildPanelModel(snapshot(holdings, () => [110, 100], { hideAmounts }), { view });

/** A session and a page showing it; `show()` sends the page the current screen. */
function connected(holdings: Holding[] = HOLDINGS, view: PanelView = 'stocks') {
  const h = sessionHarness(holdings);
  const p = page();
  p.send('state', portfolio(view));
  let hide = false;
  const c = {
    h,
    p,
    model: (): ImportModel => buildImportModel(h.session, { hideAmounts: hide }),
    show: () => p.send('import', h.ends.length > 0 ? null : c.model()),
    hide(on: boolean) {
      hide = on;
      c.show();
    },
    /** What was clicked on the page reaches the session, and the page gets the screen that results. */
    async deliver(): Promise<void> {
      for (const action of p.actions()) {
        const msg = parseWebviewMessage({ type: 'import', import: action });
        assert.ok(msg?.type === 'import', `refused: ${JSON.stringify(action)}`);
        h.session.act(msg.import);
      }
      await settle();
      c.show();
    },
    async choose(file = fidelityFile([['Individual', 'AAPL', 2, 100], ['ROTH IRA', 'MSFT', 3, 200]])): Promise<void> {
      h.dialogs.files.push(file);
      p.click(p.key('choose'));
      await c.deliver();
    },
  };
  c.show();
  return c;
}

const select = (p: Page, key: string, value: string) => {
  const element = p.key(key);
  element.value = value;
  p.fire(element, 'change');
};

describe('media/import.js: the start screen', () => {
  it('says what a file of another broker needs', () => {
    const [intro] = connected().p.all((e) => e.textContent.startsWith('Files of other brokers'));
    assert.strictEqual(intro.textContent, 'Files of other brokers work too if they have a symbol or ISIN, a quantity, and a purchase price or total cost. You will be asked which column is which.');
  });
});

describe('media/panel.js: where the import starts', () => {
  const labels = (p: Page) => p.byClass('toolbar')[0].children.map((b) => b.textContent);

  for (const view of ['stocks', 'crypto'] as const) {
    it(`has an Import button left of "Add holding" in the ${view} view`, () => {
      const p = page();
      p.send('state', portfolio(view));
      assert.deepStrictEqual(labels(p).slice(-2), ['Import', 'Add holding']);
      p.posted.length = 0;
      p.click(p.button('Import'));
      assert.deepStrictEqual(p.posted, [{ type: 'startImport' }]);
    });
  }

  it('has no toolbar in the heatmap view', () => {
    const p = page();
    p.send('state', portfolio('heatmap'));
    assert.deepStrictEqual(labels(p), []);
  });

  it('offers the import beside the first holding of an empty portfolio', () => {
    const p = page();
    p.send('state', portfolio('stocks', []));
    p.posted.length = 0;
    p.click(p.button('Import from your broker'));
    assert.deepStrictEqual(p.posted, [{ type: 'startImport' }]);
  });

  it('keeps only the views and the eye button above the import screen, and leaves both alone on a refresh', () => {
    const c = connected();
    const p = c.p;
    assert.ok(p.app.classList.contains('importing'));
    const tools = p.byClass('toolbar')[0];
    assert.deepStrictEqual(tools.children.map((b) => b.getAttribute('aria-label')), ['Hide amounts']);
    const tabs = () => p.byClass('view-toggle')[0].children;
    assert.deepStrictEqual(tabs().map((t) => t.getAttribute('aria-checked')), ['false', 'false', 'false']);
    const before = { eye: tools.children[0], tab: tabs()[0], choose: p.key('choose'), heading: p.heading() };
    before.choose.focus();
    p.send('state', portfolio('stocks', [hold('AAPL', 'US', 5)]));
    p.history({ key: 'k', title: 't', values: [], errors: [] });
    assert.strictEqual(tools.children[0], before.eye);
    assert.strictEqual(tabs()[0], before.tab);
    assert.strictEqual(p.key('choose'), before.choose);
    assert.strictEqual(p.heading(), before.heading);
    assert.strictEqual(p.focused(), before.choose);
    p.posted.length = 0;
    p.click(tabs()[1]);
    assert.deepStrictEqual(p.posted, [{ type: 'setView', view: 'crypto' }]);
  });

  it('draws the chart again after an import, and not during one', () => {
    const c = connected();
    const drawn = () => c.p.board().textContent.includes('The chart that came in');
    c.p.send('state', portfolio('stocks', [hold('AAPL', 'US', 9)]));
    c.p.history({ key: 'k', title: 'The chart that came in', values: [], errors: [], message: 'No price history available.' });
    assert.ok(!drawn(), 'there is no room to draw in');
    c.p.send('import', null);
    assert.ok(drawn());
  });

  it('reports diagnostics while importing, with nothing below the top bar counted as shown', () => {
    const c = connected();
    const last = () => c.p.posted.filter((m) => m.type === 'diag').at(-1)!;
    c.p.send('import', null);
    assert.strictEqual(last().rangeButtons, 3);
    c.p.send('import', c.model());
    c.p.posted.length = 0;
    c.p.send('state', portfolio('stocks', [hold('AAPL', 'US', 9)]));
    assert.deepStrictEqual([last().importStep, last().rangeButtons, last().viewButtons], ['start', 0, 3]);
  });

  it('does not take the focus from elsewhere when the import is over', () => {
    const c = connected();
    const elsewhere = c.p.byClass('titleblock')[0];
    elsewhere.focus();
    c.p.send('import', null);
    assert.strictEqual(c.p.focused(), elsewhere);
  });

  it('builds the whole top bar again after an import', () => {
    const c = connected();
    c.p.send('import', null);
    const tools = c.p.byClass('toolbar')[0];
    assert.ok(tools.children.length > 2);
    assert.deepStrictEqual(labels(c.p).slice(-2), ['Import', 'Add holding']);
    assert.strictEqual(c.p.byClass('view-toggle')[0].children[0].getAttribute('aria-checked'), 'true');
    // And only the eye again for the next one, also when nothing about it changed.
    c.p.send('import', c.model());
    assert.strictEqual(tools.children.length, 1);
  });

  it('starts the page at the top after an import, and focuses the button without scrolling', () => {
    const c = connected();
    assert.deepStrictEqual(c.p.scrolls, []);
    FakeElement.focusOptions = undefined;
    c.p.send('import', null);
    assert.deepStrictEqual(c.p.scrolls, [[0, 0]]);
    assert.strictEqual(c.p.focused(), c.p.button('Import'));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(FakeElement.focusOptions)), { preventScroll: true });
    c.p.send('import', null);
    assert.strictEqual(c.p.scrolls.length, 1, 'not for a message that ends nothing');
  });

  it('keeps the eye button current, with the focus on it', () => {
    const c = connected();
    const tools = c.p.byClass('toolbar')[0];
    tools.children[0].focus();
    c.p.send('state', portfolio('stocks', [hold('AAPL', 'US')], true));
    assert.strictEqual(tools.children[0].getAttribute('aria-label'), 'Show amounts');
    assert.strictEqual(c.p.focused(), tools.children[0]);
  });

  it('brings the portfolio back afterwards, with the focus on the Import button, also after new quotes', () => {
    const c = connected();
    c.p.send('import', null);
    assert.ok(!c.p.app.classList.contains('importing'));
    assert.strictEqual(c.p.focused(), c.p.button('Import'));
    c.p.send('state', portfolio('stocks', [hold('AAPL', 'US', 9)]));
    assert.strictEqual(c.p.focused(), c.p.button('Import'), 'the new button has it');
  });

  it('puts the focus on the current view where there is no Import button', () => {
    const c = connected(HOLDINGS, 'heatmap');
    c.p.send('import', null);
    const tab = c.p.byClass('view-toggle')[0].children[2];
    assert.strictEqual(tab.getAttribute('aria-checked'), 'true');
    assert.strictEqual(c.p.focused(), tab);
  });

  it('reports the step on screen', () => {
    const c = connected();
    const last = () => c.p.posted.filter((m) => m.type === 'diag').at(-1)!.importStep;
    assert.strictEqual(last(), 'start');
    c.p.send('import', null);
    assert.strictEqual(last(), '');
  });
});

describe('media/import.js: every screen', () => {
  it('moves the focus to the title of a new step, and nowhere else on an update', async () => {
    const c = connected();
    assert.strictEqual(c.p.focused(), c.p.heading());
    assert.strictEqual(c.p.heading().getAttribute('tabindex'), '-1');
    c.p.key('choose').focus();
    c.show();
    assert.strictEqual(c.p.focused(), c.p.key('choose'));
    await c.choose();
    assert.strictEqual(c.p.heading().textContent, '2 holdings from Fidelity');
    assert.strictEqual(c.p.focused(), c.p.heading());
  });

  it('waits for the panel to have the focus before it takes it', () => {
    const h = sessionHarness();
    const p = page();
    p.send('state', portfolio());
    p.documentFocus(false);
    p.send('import', buildImportModel(h.session, { hideAmounts: false }));
    assert.strictEqual(p.focused(), p.body);
    p.documentFocus(true);
    assert.strictEqual(p.focused(), p.heading());
  });

  it('posts one message per click', () => {
    const c = connected();
    c.p.posted.length = 0;
    c.p.click(c.p.key('choose'));
    c.p.click(c.p.key('cancel'));
    assert.deepStrictEqual(c.p.actions(), [{ action: 'choose' }, { action: 'cancel' }]);
  });

  it('shows an error where it is read out politely', async () => {
    const c = connected();
    await c.choose(unknownFile(['%PDF-1.4'], 'a.pdf'));
    const error = c.p.byClass('import-error')[0];
    assert.deepStrictEqual([error.getAttribute('role'), error.classList.contains('hidden')], ['status', false]);
    assert.match(error.textContent, /This is a PDF/);
  });

  it('writes text only, and no style attributes', async () => {
    const c = connected();
    await c.choose(fidelityFile([['<img src=x>', 'AAPL', 1, 1, '<b>bold</b>'], ['B', 'MSFT', 1, 1]]));
    assert.deepStrictEqual(c.p.all((e) => e.tag === 'img' || e.tag === 'b'), []);
    assert.ok(c.p.app.textContent.includes('<b>bold</b>'));
    assert.deepStrictEqual(c.p.all((e) => e.getAttribute('style') !== null), []);
  });

  it('clears the page when the import is over', () => {
    const c = connected();
    c.p.send('import', null);
    assert.strictEqual(c.p.byClass('import')[0].children.length, 0);
  });
});

describe('media/import.js: matching columns', () => {
  async function columns() {
    const c = connected();
    await c.choose(unknownFile(PLAIN));
    return c;
  }

  it('posts the chosen column, or none, and labels every control', async () => {
    const { p } = await columns();
    p.posted.length = 0;
    select(p, 'account', '4');
    select(p, 'symbol', '');
    select(p, 'market', 'NSE');
    assert.deepStrictEqual(p.actions(), [{ action: 'column', field: 'account', column: 4 }, { action: 'column', field: 'symbol' }, { action: 'market', market: 'NSE' }]);
    const controls = p.all((e) => e.tag === 'select' || e.tag === 'input');
    assert.strictEqual(controls.length, 9);
    for (const control of controls) {
      const id = control.getAttribute('id');
      assert.strictEqual(p.all((e) => e.tag === 'label' && e.getAttribute('for') === id).length, 1, `label of ${id}`);
    }
  });

  it('keeps what is being typed, and enables Continue once nothing is missing', async () => {
    const c = await columns();
    const { p } = c;
    const input = p.key('broker');
    const next = p.key('continue');
    const problem = () => p.all((e) => e.getAttribute('id') === 'import-problem')[0].textContent;
    assert.deepStrictEqual([next.disabled, problem(), next.getAttribute('aria-describedby')], [true, 'Enter the name of your broker.', 'import-problem']);
    input.focus();
    input.value = 'My  Broker';
    p.fire(input, 'input');
    await c.deliver();
    assert.strictEqual(p.key('broker'), input, 'the field is not built anew');
    assert.strictEqual(input.value, 'My  Broker', 'nor overwritten with the tidied name');
    assert.strictEqual(p.focused(), input);
    assert.deepStrictEqual([next.disabled, problem()], [false, '']);
    p.click(next);
    await c.deliver();
    assert.strictEqual(c.h.step(), 'review');
  });

  it('draws the preview again as the choices change', async () => {
    const c = await columns();
    const cells = () => c.p.all((e) => e.tag === 'td').map((e) => e.textContent);
    assert.deepStrictEqual(cells().slice(0, 3), ['AAPL', '10', '$150.50']);
    select(c.p, 'quantity', '');
    await c.deliver();
    assert.deepStrictEqual(cells().slice(0, 2), ['AAPL', '$150.50']);
  });
});

describe('media/import.js: checking', () => {
  it('updates one progress bar, and reads out only the start and each quarter', async () => {
    const c = connected();
    c.h.lookups.hold();
    await c.choose(fidelityFile(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((s) => ['Individual', `ZZ${s}`, 1, 1])));
    const bar = c.p.all((e) => e.tag === 'progress')[0];
    const spoken = c.p.byClass('visually-hidden')[0];
    const at = (done: number) => {
      c.h.session.state = { step: 'checking', done, total: 8 };
      c.show();
      assert.strictEqual(c.p.all((e) => e.tag === 'progress')[0], bar);
      return [bar.getAttribute('value'), bar.getAttribute('max'), bar.getAttribute('aria-valuetext'), spoken.textContent];
    };
    assert.deepStrictEqual(at(1), ['1', '8', 'Checking 1 of 8 symbols', 'Checking 0 of 8 symbols']);
    assert.deepStrictEqual(at(2), ['2', '8', 'Checking 2 of 8 symbols', 'Checking 2 of 8 symbols']);
    assert.deepStrictEqual(at(3), ['3', '8', 'Checking 3 of 8 symbols', 'Checking 2 of 8 symbols']);
  });

  it('reads out the new total when the number of symbols turns out to be another', async () => {
    const c = connected();
    c.h.lookups.hold();
    await c.choose(fidelityFile([['A', 'AAPL', 1, 1], ['B', 'AAPL', 1, 1]]));
    // The screen is sent once before the lookups have counted the distinct symbols, and again after.
    const at = (total: number, text: string) => c.p.send('import', { ...c.model(), visit: 99, screen: 'again', progress: { done: 0, total, text } });
    at(2, 'Checking 0 of 2 symbols');
    at(1, 'Checking 0 of 1 symbol');
    assert.strictEqual(c.p.byClass('visually-hidden')[0].textContent, 'Checking 0 of 1 symbol');
  });
});

describe('media/import.js: the review', () => {
  async function review(holdings?: Holding[]) {
    const c = connected(holdings);
    await c.choose();
    c.p.posted.length = 0;
    return c;
  }
  const tick = (p: Page, key: string, on: boolean) => {
    const box = p.key(key);
    box.checked = on;
    p.fire(box, 'change');
  };

  it('ticks without building the table again, and keeps "select all" right', async () => {
    const c = await review();
    const { p } = c;
    const table = p.byClass('import-rows')[0];
    const [all, first, second] = [p.key('all'), p.key('row-0'), p.key('row-1')];
    assert.deepStrictEqual([all.checked, all.indeterminate, first.checked, second.checked], [true, false, true, true]);
    first.focus();
    tick(p, 'row-0', false);
    assert.deepStrictEqual([all.checked, all.indeterminate], [false, true], 'at once, without waiting for the extension');
    assert.deepStrictEqual(p.posted.filter((m) => m.type === 'import').length, 1);
    await c.deliver();
    assert.strictEqual(c.h.review().rows[0].ticked, false);
    assert.strictEqual(p.byClass('import-rows')[0], table);
    assert.strictEqual(p.key('row-0'), first);
    assert.strictEqual(p.focused(), first);
    assert.strictEqual(p.key('import').textContent, 'Import 1 and replace 1');
    tick(p, 'all', false);
    assert.deepStrictEqual([first.checked, second.checked], [false, false]);
    assert.deepStrictEqual(p.posted.filter((m) => m.type === 'import').map((m) => m.import), [{ action: 'allRows', on: false }]);
    await c.deliver();
    assert.deepStrictEqual([p.key('import').disabled, p.key('import').getAttribute('aria-disabled')], [true, 'true']);
  });

  it('can be reached by keyboard: the table scrolls, the choices are a fieldset with a legend', async () => {
    const { p } = await review();
    const table = p.byClass('import-rows')[0];
    assert.deepStrictEqual([table.getAttribute('tabindex'), table.getAttribute('role'), table.getAttribute('aria-label')], ['0', 'region', 'Holdings to import']);
    const set = p.all((e) => e.tag === 'fieldset')[0];
    assert.strictEqual(set.children[0].tag, 'legend');
    for (const radio of set.all((e) => e.getAttribute('type') === 'radio')) {
      assert.strictEqual(set.all((e) => e.tag === 'label' && e.getAttribute('for') === radio.getAttribute('id')).length, 1);
    }
    assert.ok(p.all((e) => e.tag === 'th').every((th) => th.getAttribute('scope') === 'col'));
    assert.strictEqual(p.key('row-0').getAttribute('aria-label'), 'Import US:AAPL (…2345 Individual)');
  });

  it('posts the chosen mode, and keeps the focus on it when the numbers change', async () => {
    const c = await review();
    const { p } = c;
    const radio = p.key('mode-add');
    radio.focus();
    radio.checked = true;
    p.fire(radio, 'change');
    await c.deliver();
    assert.strictEqual(c.h.review().mode, 'add');
    assert.strictEqual(p.key('mode-add'), radio, 'the choices are not drawn again for this');
    c.h.elsewhere([...HOLDINGS, held('x', 'PEP')]);
    c.h.session.holdingsChanged();
    c.show();
    const redrawn = p.key('mode-add');
    assert.notStrictEqual(redrawn, radio);
    assert.strictEqual(p.focused(), redrawn);
    assert.strictEqual(redrawn.checked, true);
    assert.match(p.byClass('import-notice')[0].textContent, /changed in the meantime/);
  });

  it('keeps the focus on the same control when the screen is built anew', async () => {
    const c = await review();
    for (const key of ['row-1', 'mode-replace-all', 'import', 'table']) {
      const before = c.p.key(key);
      before.focus();
      c.hide(key !== 'mode-replace-all' && key !== 'table');
      assert.notStrictEqual(c.p.key(key), before, `${key}: built anew`);
      assert.strictEqual(c.p.focused(), c.p.key(key), key);
    }
  });

  it('sends the number of the screen on show with Import, and nothing while it saves', async () => {
    const c = await review([held('h', 'KO')]);
    const { p } = c;
    const button = p.key('import');
    p.click(button);
    assert.deepStrictEqual(p.actions(), [{ action: 'import', rev: c.h.session.rev }]);
    const model = c.model();
    p.send('import', { ...model, review: { ...model.review!, saving: true } });
    assert.strictEqual(button.getAttribute('aria-disabled'), 'true');
    assert.strictEqual(button.disabled, false, 'it would lose the focus');
    p.click(button);
    assert.deepStrictEqual(p.actions(), []);
  });

  it('saves once for a double click', async () => {
    const c = await review();
    c.p.click(c.p.key('import'));
    c.p.click(c.p.key('import'));
    await c.deliver();
    assert.strictEqual(c.h.applied.length, 1);
    assert.strictEqual(c.p.byClass('import')[0].children.length, 0);
  });

  it('takes no ticks, choices or Cancel while it saves, and keeps the focus', async () => {
    const c = await review();
    const { p } = c;
    const saving = () => {
      const model = c.model();
      return { ...model, review: { ...model.review!, saving: true } };
    };
    p.send('import', saving());
    const [box, all, radio, cancel] = [p.key('row-0'), p.key('all'), p.key('mode-add'), p.key('cancel')];
    for (const control of [box, all, radio, cancel]) {
      assert.strictEqual(control.getAttribute('aria-disabled'), 'true', control.getAttribute('data-key')!);
      assert.strictEqual(control.disabled, false, 'it would lose the focus');
    }
    for (const control of [box, all, radio]) {
      let prevented = false;
      control.listeners.get('click')!({ preventDefault: () => (prevented = true) });
      assert.ok(prevented, `${control.getAttribute('data-key')} does not change`);
    }
    // Where a browser changes it all the same, it is put back.
    for (const [control, on] of [[box, false], [all, false], [radio, true]] as const) {
      control.checked = on;
      p.fire(control, 'change');
    }
    p.click(cancel);
    assert.deepStrictEqual(p.actions(), []);
    assert.deepStrictEqual([box.checked, all.checked, radio.checked, p.key('mode-replace-broker').checked], [true, true, false, true]);
  });

  it('shows the ticks and the choice of the model once saving is over', async () => {
    const c = await review();
    const { p } = c;
    const model = c.model();
    p.send('import', { ...model, review: { ...model.review!, saving: true } });
    p.key('row-0').checked = false;
    p.key('mode-add').checked = true;
    p.key('mode-replace-broker').checked = false;
    p.send('import', { ...model, error: 'Your holdings could not be saved. Try again.' });
    assert.deepStrictEqual([p.key('row-0').checked, p.key('mode-replace-broker').checked, p.key('mode-add').checked], [true, true, false]);
    for (const key of ['row-0', 'all', 'mode-add', 'cancel']) assert.strictEqual(p.key(key).getAttribute('aria-disabled'), 'false', key);
  });

  it('keeps the scroll position of the table when it is built anew', async () => {
    const c = await review();
    c.p.key('table').scrollTop = 140;
    c.hide(true);
    assert.strictEqual(c.p.key('table').scrollTop, 140);
  });

  it('changes both sentences with every tick, in place, and reads them out', async () => {
    const c = connected([held('f', 'AAPL', 'Fidelity', '…2345 Individual'), held('g', 'MSFT', 'Fidelity', '…2345 ROTH IRA'), held('h', 'AAPL'), held('i', 'MSFT')]);
    await c.choose();
    const { p } = c;
    const notes = () => p.byClass('import-note');
    const spoken = () => p.byClass('import-spoken')[0];
    const [first, set] = [notes(), p.all((e) => e.tag === 'fieldset')[0]];
    const radios = set.all((e) => e.getAttribute('type') === 'radio');
    // Gone and twice of "replace", twice of "add"; "delete all" has neither.
    assert.strictEqual(first.length, 3);
    const texts = () => notes().slice(0, 2).map((e) => e.textContent);
    assert.deepStrictEqual(texts(), ['', 'You already have AAPL and MSFT, added by hand. They will be there twice.']);
    assert.strictEqual(spoken().textContent, '', 'nothing is read out for a screen that just appeared');
    assert.strictEqual(spoken().getAttribute('role'), 'status');
    const tick = async (key: string, on: boolean) => {
      const box = p.key(key);
      box.checked = on;
      p.fire(box, 'change');
      await c.deliver();
    };
    await tick('row-0', false);
    assert.deepStrictEqual(texts(), ['1 of them is not among the rows you import and will be gone: AAPL.', 'You already have MSFT, added by hand. It will be there twice.']);
    assert.strictEqual(spoken().textContent, texts().join(' '));
    await tick('row-1', false);
    assert.deepStrictEqual(texts(), ['2 of them are not among the rows you import and will be gone: AAPL and MSFT.', '']);
    await tick('row-0', true);
    assert.deepStrictEqual(texts(), ['1 of them is not among the rows you import and will be gone: MSFT.', 'You already have AAPL, added by hand. It will be there twice.']);
    assert.deepStrictEqual(notes(), first, 'not drawn again');
    assert.deepStrictEqual(set.all((e) => e.getAttribute('type') === 'radio'), radios);
  });

  it('says what becomes of other accounts before the holdings that go by name', async () => {
    const c = connected([held('f', 'AAPL', 'Fidelity', '…2345 Individual'), held('g', 'KO', 'Fidelity', '…2345 Individual'), held('h', 'T', 'Fidelity', 'Joint')]);
    await c.choose();
    const warnings = c.p.byClass('import-mode')[0].all((e) => e.classList.contains('warn')).map((e) => e.textContent);
    assert.ok(/ in Joint and will be gone\./.test(warnings[0]), warnings[0]);
    assert.ok(/not among the rows you import/.test(warnings[1]), warnings[1]);
  });

  it('collapses a long list of rows that are left out', async () => {
    const left = (n: number) => Array.from({ length: n }, (_, i) => ['Individual', `-NVDA26061${i}C200`, 1, 1] as [string, string, number, number]);
    for (const [n, collapsed] of [[5, false], [6, true]] as const) {
      const c = connected();
      await c.choose(fidelityFile([['Individual', 'AAPL', 1, 1], ...left(n)]));
      assert.strictEqual(c.p.byClass('import-left')[0].children.length, n);
      assert.strictEqual(c.p.all((e) => e.tag === 'details').length, collapsed ? 1 : 0, `${n} rows`);
    }
  });
});

describe('media/import.js: "Discard this import?"', () => {
  async function asked() {
    const c = connected();
    await c.choose();
    const row = c.p.key('row-1');
    row.focus();
    c.h.session.leave('crypto');
    c.show();
    return { c, row };
  }

  it('asks with the focus on "Keep importing", and gives the focus back afterwards', async () => {
    const { c, row } = await asked();
    const group = c.p.byClass('import-leave')[0];
    assert.deepStrictEqual([group.classList.contains('hidden'), group.getAttribute('aria-label')], [false, 'Discard this import?']);
    assert.strictEqual(c.p.focused(), c.p.key('keep'));
    c.p.posted.length = 0;
    c.p.click(c.p.key('keep'));
    await c.deliver();
    assert.ok(group.classList.contains('hidden') && group.children.length === 0);
    assert.strictEqual(c.p.focused(), row);
  });

  it('gives the focus back to a view tab in the top bar', async () => {
    const c = connected();
    await c.choose();
    const tab = c.p.byClass('view-toggle')[0].children[1];
    tab.focus();
    c.h.session.leave('crypto');
    c.show();
    c.p.click(c.p.key('keep'));
    await c.deliver();
    assert.strictEqual(c.p.focused(), tab);
  });

  it('posts Discard', async () => {
    const { c } = await asked();
    c.p.posted.length = 0;
    c.p.click(c.p.key('discard'));
    assert.deepStrictEqual(c.p.actions(), [{ action: 'discard' }]);
  });
});

describe('media/import.css: focus', () => {
  it("hides VS Code's own outline on a clicked control, and keeps the keyboard ring", () => {
    // VS Code gives every webview `input:focus, select:focus { outline: ... }`, which a mouse click would show.
    const css = read('import.css');
    const hidden = css.indexOf('#app .import input:focus,\n#app .import select:focus {\n  outline: none;\n}');
    const ring = css.indexOf('#app .import input:focus-visible,\n#app .import select:focus-visible,');
    // Both rules weigh the same, so the later one wins: the ring has to come second.
    assert.ok(hidden >= 0 && ring > hidden);
  });
});
