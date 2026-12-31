import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { hold, snapshot } from '../visualsHelpers';
import { buildPanelModel, PanelModel } from '../../src/panel/model';
import { Holding } from '../../src/types';

const media = path.join(__dirname, '..', '..', '..', 'media');
const source = fs.readFileSync(path.join(media, 'panel.js'), 'utf8');

/** Just enough of an element for media/panel.js to build the page; nothing is laid out. */
class FakeElement {
  className = '';
  text = '';
  children: FakeElement[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, () => void>();
  dataset = {};
  style = { setProperty: () => undefined };
  classList = {
    contains: (name: string) => this.className.split(' ').includes(name),
    toggle: (name: string, on: boolean) => {
      this.className = [...this.className.split(' ').filter((c) => c && c !== name), ...(on ? [name] : [])].join(' ');
    },
  };
  constructor(readonly tag: string) {}
  get childNodes() {
    return this.children;
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(text: string) {
    this.text = text;
    this.children = [];
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, listener);
  }
  appendChild(el: FakeElement) {
    this.children.push(el);
  }
  replaceChildren(...kids: FakeElement[]) {
    this.text = '';
    this.children = kids;
  }
  contains(el: unknown): boolean {
    return el === this || this.children.some((c) => c.contains(el));
  }
  /** Only the page's own diagnostics use selectors, and those are not looked at here. */
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  all(match: (el: FakeElement) => boolean): FakeElement[] {
    return [...(match(this) ? [this] : []), ...this.children.flatMap((c) => c.all(match))];
  }
}

/** media/panel.js showing `model`, with a stand-in for visuals.js; `posted` collects what it sends to the extension. */
function showPanel(model: PanelModel, spark = false) {
  const app = new FakeElement('div');
  const posted: Array<Record<string, unknown>> = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const document = {
    getElementById: () => app,
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => Object.assign(new FakeElement('#text'), { text }),
    addEventListener: () => undefined,
  };
  const visuals = { el: new FakeElement('div'), addButton: new FakeElement('button'), render: () => undefined, settle: () => undefined, drawn: () => [], hasSpark: () => spark, sparkCell: () => new FakeElement('svg') };
  vm.runInNewContext(source, {
    document,
    window: { addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener) },
    acquireVsCodeApi: () => ({ postMessage: (m: Record<string, unknown>) => posted.push(m) }),
    StonksVisuals: { create: () => visuals },
    MutationObserver: class {
      observe() {}
    },
  });
  listeners.get('message')!({ data: { type: 'state', model: JSON.parse(JSON.stringify(model)) } });
  const rows = app.all((e) => e.tag === 'tr' && e.all((c) => c.className === 'actions').length > 0);
  return { rows, posted };
}

const button = (row: FakeElement, name: string) => row.all((e) => e.tag === 'button' && e.attributes.get('aria-label') === name)[0];

describe('media/panel.js holdings table', () => {
  const long = 'Joint account with a very long name that does not fit';
  const holdings: Holding[] = [
    hold('AAPL', 'US', 1, 100, '2026-01-05', 'typed'),
    { ...hold('AAPL', 'US', 1, 100, undefined, 'ind'), source: { broker: 'Fidelity', account: long } },
    { ...hold('AAPL', 'US', 1, 100, undefined, 'roth'), source: { broker: 'Fidelity', account: '<b>ROTH</b>' } },
  ];
  const model = (hideAmounts = false) => buildPanelModel(snapshot(holdings, () => [110, 100], { hideAmounts }));

  for (const [what, hidden, spark] of [['amounts shown', false, false], ['amounts hidden and sparklines on', true, true]] as const) {
    it(`shows the broker and account as a second line, with the whole name in the tooltip (${what})`, () => {
      const { rows } = showPanel(model(hidden), spark);
      assert.strictEqual(rows.length, 3);
      const symbol = (i: number) => rows[i].children[0];
      const notes = rows.map((r) => r.all((e) => e.className === 'cell-note').map((e) => e.textContent));
      assert.deepStrictEqual(notes, [[], [`${long} · Fidelity`], ['<b>ROTH</b> · Fidelity']], 'as text, never as HTML');
      assert.strictEqual(symbol(1).children[0].attributes.get('title'), `Fidelity · ${long}`);
      assert.strictEqual(symbol(1).children[0].children[0].textContent, 'AAPL');
    });
  }

  it('leaves the cell of a hand-typed holding as it was', () => {
    const cell = showPanel(model()).rows[0].children[0];
    assert.strictEqual(cell.className, 'symbol');
    assert.deepStrictEqual(cell.children.map((c) => [c.tag, c.text, c.attributes.get('title'), c.children.length]), [['span', 'AAPL', 'Bought 2026-01-05', 0]]);
  });

  it('names the account on the edit and remove buttons, which act on their own row', () => {
    const { rows, posted } = showPanel(model());
    assert.ok(button(rows[0], 'Edit US:AAPL') && button(rows[0], 'Remove US:AAPL'));
    button(rows[2], 'Edit US:AAPL (Fidelity · <b>ROTH</b>)').listeners.get('click')!();
    button(rows[1], `Remove US:AAPL (Fidelity · ${long})`).listeners.get('click')!();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(posted.filter((m) => m.type === 'action'))), [
      { type: 'action', action: 'edit', id: 'roth' },
      { type: 'action', action: 'remove', id: 'ind' },
    ]);
    for (const r of rows) assert.ok(button(r, 'Pin US:AAPL to the status bar'), 'one pin for all rows of the symbol');
  });
});
