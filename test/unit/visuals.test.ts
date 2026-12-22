import * as assert from 'assert';
import { MemStore } from '../controllerSetup';
import { PanelPrefs, VISUALS_KEY } from '../../src/panel/prefs';
import { HISTORY_BUILDERS, QUOTE_BUILDERS } from '../../src/panel/visualModels';
import { CATALOGUE, DEFAULT_VISUALS, historySpanFor, sanitizeVisuals, VisualId, VISUALS } from '../../src/panel/visuals';

describe('visuals registry', () => {
  it('lists the eleven visuals in catalogue order with what each needs and where it goes', () => {
    assert.deepStrictEqual(
      VISUALS.map((v) => [v.id, v.needs, v.placement]),
      [
        ['donut', 'quotes', 'board'],
        ['market', 'quotes', 'board'],
        ['pl', 'quotes', 'board'],
        ['profitPie', 'quotes', 'board'],
        ['map', 'quotes', 'board'],
        ['stats', 'month', 'board'],
        ['daily', 'month', 'board'],
        ['mix', 'month', 'board'],
        ['calendar', 'quarter', 'board'],
        ['weekday', 'quarter', 'board'],
        ['spark', 'month', 'table'],
      ],
    );
    assert.deepStrictEqual(DEFAULT_VISUALS, ['donut', 'pl', 'stats', 'spark']);
  });

  it('has a builder for every visual, on the side its needs say', () => {
    assert.deepStrictEqual(Object.keys(QUOTE_BUILDERS).sort(), VISUALS.filter((v) => v.needs === 'quotes').map((v) => v.id).sort());
    assert.deepStrictEqual(Object.keys(HISTORY_BUILDERS).sort(), VISUALS.filter((v) => v.needs !== 'quotes').map((v) => v.id).sort());
  });

  it('the catalogue carries names and notes, not the data needs', () => {
    assert.strictEqual(CATALOGUE.length, 11);
    for (const c of CATALOGUE) {
      assert.deepStrictEqual(Object.keys(c).sort(), ['id', 'name', 'note', 'placement']);
      assert.ok(c.name && c.note);
    }
  });
});

describe('sanitizeVisuals', () => {
  it('keeps the order, drops unknown ids and duplicates', () => {
    assert.deepStrictEqual(sanitizeVisuals(['spark', 'donut', 'nope', 'spark', 1, null, 'pl', 'toString']), ['spark', 'donut', 'pl']);
    assert.deepStrictEqual(sanitizeVisuals([]), []);
    assert.deepStrictEqual(sanitizeVisuals(['nope']), []);
  });

  it('is undefined for anything but an array', () => {
    for (const bad of [undefined, null, 'donut', 3, {}, new Set(['donut'])]) assert.strictEqual(sanitizeVisuals(bad), undefined);
  });
});

describe('historySpanFor', () => {
  it('is the smallest span that serves the layout', () => {
    const cases: Array<[VisualId[], string | undefined]> = [
      [[], undefined],
      [['donut', 'market', 'pl', 'profitPie', 'map'], undefined],
      [['stats'], '1mo'],
      [['daily'], '1mo'],
      [['mix'], '1mo'],
      [['spark'], '1mo'],
      [['donut', 'pl', 'stats', 'spark'], '1mo'],
      [['calendar'], '3mo'],
      [['weekday'], '3mo'],
      [['stats', 'calendar'], '3mo'],
      [['weekday', 'spark', 'donut'], '3mo'],
    ];
    for (const [layout, span] of cases) assert.strictEqual(historySpanFor(layout), span, layout.join());
  });
});

describe('PanelPrefs visuals', () => {
  it('has the default layout until something is saved, and never hands out the shared default array', () => {
    const prefs = new PanelPrefs(new MemStore());
    assert.deepStrictEqual(prefs.visuals, ['donut', 'pl', 'stats', 'spark']);
    prefs.visuals.push('map');
    assert.deepStrictEqual(prefs.visuals, ['donut', 'pl', 'stats', 'spark']);
  });

  it('persists a change; an empty layout is a choice and survives a restart', async () => {
    const mem = new MemStore();
    await new PanelPrefs(mem).setVisuals(['map', 'donut']);
    assert.deepStrictEqual(mem.data.get(VISUALS_KEY), ['map', 'donut']);
    assert.deepStrictEqual(new PanelPrefs(mem).visuals, ['map', 'donut']);
    const prefs = new PanelPrefs(mem);
    await prefs.setVisuals([]);
    assert.deepStrictEqual(prefs.visuals, []);
    assert.deepStrictEqual(mem.data.get(VISUALS_KEY), []);
    assert.deepStrictEqual(new PanelPrefs(mem).visuals, []);
  });

  it('falls back to the default for junk, and cleans a partly valid list', () => {
    const mem = new MemStore();
    for (const bad of ['donut', 7, null, {}, true]) {
      mem.data.set(VISUALS_KEY, bad);
      assert.deepStrictEqual(new PanelPrefs(mem).visuals, ['donut', 'pl', 'stats', 'spark']);
    }
    mem.data.set(VISUALS_KEY, ['retired', 'pl', 5, 'pl', 'map']);
    assert.deepStrictEqual(new PanelPrefs(mem).visuals, ['pl', 'map']);
  });
});
