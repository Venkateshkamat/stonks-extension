import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { DEFAULT_VISUALS } from '../../src/panel/visuals';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Wanted {
  layout: string[];
  at: number;
  older: string[];
}
interface Mark {
  row?: number;
}
interface StonksVisuals {
  DEFAULT_LAYOUT: string[];
  moved(layout: string[], id: string, by: number, onBoard: (id: string) => boolean): string[];
  changed(wanted: Wanted | null, from: string[], to: string[], now: number): Wanted;
  reconcile(wanted: Wanted | null, hostLayout: string[], now: number): { layout: string[]; wanted: Wanted | null };
  squarify(sizes: number[], width: number, height: number): Rect[];
  ticks(lo: number, hi: number, count: number): number[];
  axisLabels(axis: { kind: 'money' | 'percent'; symbol?: string; locale?: string }, steps: number[], signed?: boolean): string[];
  labelIndexes(labels: string[], band: number): number[];
  nextMark(marks: Mark[], current: number, key: string): number;
  textWidth(text: string, size: number): number;
  slicePath(cx: number, cy: number, outer: number, inner: number, from: number, to: number): string;
  fit(text: string, size: number, width: number): string;
}

const media = path.join(__dirname, '..', '..', '..', 'media');
const source = fs.readFileSync(path.join(media, 'visuals.js'), 'utf8');

/** media/visuals.js touches nothing but `window` when it is loaded, so its pure helpers run without a page. */
const visuals = ((): StonksVisuals => {
  const window: { StonksVisuals?: StonksVisuals } = {};
  vm.runInNewContext(source, { window });
  return window.StonksVisuals!;
})();
/** Values made inside the vm have other prototypes, which deepStrictEqual minds. */
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('media/visuals.js', () => {
  it('resets to the same default layout as the extension', () => {
    assert.deepStrictEqual(plain(visuals.DEFAULT_LAYOUT), [...DEFAULT_VISUALS]);
  });

  it('builds no HTML from strings, sets no style attribute and runs nothing on a timer', () => {
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(source));
    assert.ok(!/setAttribute\(\s*['"]style|\bstyle:/.test(source));
    assert.ok(!/setInterval|setTimeout/.test(source));
  });

  it('draws to the height the stylesheet reserves for a card', () => {
    const css = fs.readFileSync(path.join(media, 'visuals.css'), 'utf8');
    const reserved = /\.viz-body \{[^}]*min-height: (\d+)px/.exec(css)?.[1];
    assert.ok(reserved);
    assert.strictEqual(/BODY_HEIGHT = (\d+);/.exec(source)?.[1], reserved);
  });

  describe('moving a card', () => {
    const onBoard = (id: string) => id !== 'spark';
    const move = (layout: string[], id: string, by: number) => plain(visuals.moved(layout, id, by, onBoard));

    it('swaps it with its neighbour on the board and leaves the table visual where it is', () => {
      assert.deepStrictEqual(move(['donut', 'pl', 'map'], 'map', -1), ['donut', 'map', 'pl']);
      assert.deepStrictEqual(move(['donut', 'spark', 'pl'], 'pl', -1), ['pl', 'spark', 'donut']);
      assert.deepStrictEqual(move(['donut', 'spark', 'pl'], 'donut', 1), ['pl', 'spark', 'donut']);
    });

    it('does nothing at the ends or for an id that is not on the board', () => {
      assert.deepStrictEqual(move(['donut', 'pl', 'spark'], 'donut', -1), ['donut', 'pl', 'spark']);
      assert.deepStrictEqual(move(['donut', 'pl', 'spark'], 'pl', 1), ['donut', 'pl', 'spark']);
      assert.deepStrictEqual(move(['donut', 'pl', 'spark'], 'spark', -1), ['donut', 'pl', 'spark']);
    });
  });

  describe('a state that arrives after the user changed the layout', () => {
    const A = ['donut'];
    const AB = ['donut', 'map'];
    const ABC = ['donut', 'map', 'pl'];
    const shown = (w: Wanted | null, host: string[], now: number) => plain(visuals.reconcile(w, host, now).layout);

    it('shows what the extension says when nothing is pending', () => {
      assert.deepStrictEqual(shown(null, AB, 0), AB);
    });

    it('does not bring back any layout the user has moved on from', () => {
      const w = visuals.changed(visuals.changed(null, A, AB, 0), AB, ABC, 50);
      assert.deepStrictEqual(shown(w, A, 60), ABC);
      assert.deepStrictEqual(shown(w, AB, 70), ABC);
      assert.deepStrictEqual(shown(w, ABC, 80), ABC);
    });

    it('does not flicker when the user undoes a change before the extension answered', () => {
      const w = visuals.changed(visuals.changed(null, A, AB, 0), AB, A, 50);
      const first = visuals.reconcile(w, A, 60); // still from before both changes
      assert.deepStrictEqual(shown(first.wanted, AB, 70), A);
    });

    it('takes a layout that was set elsewhere, and any layout once the change is long past', () => {
      const w = visuals.changed(null, A, AB, 0);
      assert.deepStrictEqual(shown(w, ['weekday'], 10), ['weekday']);
      assert.deepStrictEqual(shown(w, A, 60_000), A);
    });
  });

  it('fills the holdings map with tiles in proportion, none overlapping', () => {
    const sizes = [35, 23, 16, 10, 9, 5, 1.5, 0.5];
    const rects = visuals.squarify(sizes, 480, 280);
    assert.strictEqual(rects.length, sizes.length);
    rects.forEach((r, i) => {
      assert.ok(Math.abs(r.w * r.h - (sizes[i] / 100) * 480 * 280) < 0.01, `area of tile ${i}`);
      assert.ok(r.x >= -1e-6 && r.y >= -1e-6 && r.x + r.w <= 480.001 && r.y + r.h <= 280.001, `tile ${i} inside`);
      for (const o of rects.slice(i + 1)) {
        assert.ok(Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x) < 1e-6 || Math.min(r.y + r.h, o.y + o.h) - Math.max(r.y, o.y) < 1e-6, 'overlap');
      }
    });
    assert.deepStrictEqual(plain(visuals.squarify([0, 0], 100, 100)), []);
    assert.deepStrictEqual(plain(visuals.squarify([5], 100, 50)), [{ x: 0, y: 0, w: 100, h: 50 }]);
  });

  it('puts axis ticks on round values, zero included', () => {
    assert.deepStrictEqual(plain(visuals.ticks(-3045, 3505, 5)), [-2000, 0, 2000]);
    assert.deepStrictEqual(plain(visuals.ticks(0, 460000, 5)), [0, 100000, 200000, 300000, 400000]);
    assert.deepStrictEqual(plain(visuals.ticks(0, 0, 5)), [0]);
  });

  describe('axis labels', () => {
    const dollars = { kind: 'money', symbol: '$', locale: 'en-US' } as const;
    const labels = (steps: number[], signed = false, axis: Parameters<StonksVisuals['axisLabels']>[0] = dollars) => plain(visuals.axisLabels(axis, steps, signed));

    it('has the decimals its step needs', () => {
      assert.deepStrictEqual(labels(visuals.ticks(-0.012, 0.012, 5), true), ['-$0.010', '-$0.005', '$0', '+$0.005', '+$0.010']);
      assert.deepStrictEqual(labels([0, 0.25, 0.5]), ['$0', '$0.25', '$0.50']);
      assert.deepStrictEqual(labels([0, 0.1, 0.2, 0.30000000000000004]), ['$0', '$0.1', '$0.2', '$0.3']);
      assert.deepStrictEqual(labels([0, 2.5, 5, 7.5]), ['$0', '$2.5', '$5', '$7.5']);
    });

    it('shortens large amounts and keeps percents as they were', () => {
      assert.deepStrictEqual(labels([0, 125000, 250000], false, { kind: 'money', symbol: '\u20b9', locale: 'en-IN' }), ['\u20b90', '\u20b91.25L', '\u20b92.5L']);
      assert.deepStrictEqual(labels([-0.5, 0, 0.5, 1], true, { kind: 'percent' }), ['-0.5%', '0%', '+0.5%', '+1%']);
    });

    it('never repeats itself, whatever the size of the amounts', () => {
      for (const axis of [dollars, { kind: 'percent' } as const]) {
        for (let e = -8; e <= 13; e++) {
          for (const k of [1, 1.2, 1.9, 3, 4.4, 7, 9.9]) {
            for (const low of [0, -0.3, -1]) {
              const found = labels(visuals.ticks(low * k * 10 ** e, k * 10 ** e, 5), true, axis);
              assert.strictEqual(new Set(found).size, found.length, found.join(' '));
            }
          }
        }
      }
    });
  });

  describe('walking the marks with the keyboard', () => {
    const go = (marks: Mark[], from: number, ...keys: string[]) => keys.map((k) => (from = visuals.nextMark(marks, from, k)));

    it('goes one mark on, stops at the ends and leaves other keys alone', () => {
      const marks = [{}, {}, {}];
      assert.deepStrictEqual(go(marks, 0, 'ArrowRight', 'ArrowDown', 'ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowUp'), [1, 2, 2, 1, 0, 0]);
      assert.deepStrictEqual(go(marks, 1, 'End', 'Home'), [2, 0]);
      assert.strictEqual(visuals.nextMark(marks, 1, 'Enter'), -1);
    });

    it('keeps the weekday in the calendar and skips the weeks without it', () => {
      // Mon Tue Wed | Mon Wed (no Tuesday) | Tue Wed (no Monday)
      const marks = [0, 1, 2, 0, 2, 1, 2].map((row) => ({ row }));
      assert.deepStrictEqual(go(marks, 1, 'ArrowRight', 'ArrowRight', 'ArrowLeft'), [5, 5, 1]);
      assert.deepStrictEqual(go(marks, 0, 'ArrowRight', 'ArrowRight'), [3, 3], 'no later Monday');
      assert.deepStrictEqual(go(marks, 2, 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft'), [4, 6, 4, 2]);
      assert.deepStrictEqual(go(marks, 2, 'ArrowDown', 'ArrowDown', 'ArrowUp'), [3, 4, 3], 'up and down go through the days');
    });
  });

  it('counts emoji and other wide characters as wider, and never cuts one in half', () => {
    const latin = visuals.textWidth('AB', 10);
    assert.ok(visuals.textWidth('\u{1f600}\u{1f680}', 10) > 2 * latin);
    assert.ok(visuals.textWidth('\u65e5\u672c', 10) > 1.6 * latin);
    assert.strictEqual(visuals.textWidth('-\u2060\u20b9', 10), latin, 'a word joiner has no width');
    assert.strictEqual(visuals.textWidth('\u091f\u093e', 10), visuals.textWidth('\u091f', 10), 'nor has a vowel sign');
    for (let width = 0; width < 120; width++) {
      const cut = visuals.fit('\u{1f600}\u{1f680}\u{1f600}\u{1f680}COIN (NSE)', 12, width);
      assert.ok(visuals.textWidth(cut, 12) <= width, `${cut} in ${width}`);
      assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(cut), 'half a character');
    }
  });

  it('writes each axis label once and leaves room between them', () => {
    const labels = Array.from({ length: 22 }, (_, i) => `${i + 1} Sept`);
    assert.deepStrictEqual(plain(visuals.labelIndexes(labels, 20)), [0, 7, 14, 21]);
    assert.deepStrictEqual(plain(visuals.labelIndexes(labels, 5)), [0, 21]);
    assert.deepStrictEqual(plain(visuals.labelIndexes(labels, 1)), [21]);
    assert.deepStrictEqual(plain(visuals.labelIndexes(labels.slice(0, 5), 50)), [0, 2, 4], 'with four, two of them would be one band apart');
    assert.deepStrictEqual(plain(visuals.labelIndexes(['a', 'b'], 400)), [0, 1]);
    assert.deepStrictEqual(plain(visuals.labelIndexes(['a'], 400)), [0]);
  });

  it('draws a slice that is the whole pie, and shortens text that does not fit', () => {
    const full = visuals.slicePath(50, 50, 40, 26, 0, 2 * Math.PI);
    assert.strictEqual(full.match(/A/g)?.length, 4, 'two halves for each ring');
    assert.strictEqual(visuals.fit('RELIANCE', 12, 100), 'RELIANCE');
    assert.strictEqual(visuals.fit('RELIANCE', 12, 40), 'RELI\u2026');
    assert.strictEqual(visuals.fit('RELIANCE (NSE)', 12, 90), 'RELIA\u2026 (NSE)', 'the market tells two listings apart');
  });
});
