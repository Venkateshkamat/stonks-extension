import * as assert from 'assert';
import { closes, datesEndingAt, hold, snapshot, utc } from '../visualsHelpers';
import { buildPanelModel } from '../../src/panel/model';
import {
  buildVisualItems, cardColors, FAILED_HISTORY, HistoryModels, largest, LOADING_HISTORY, LOADING_QUOTES, NO_HISTORY, NO_PROFIT, NO_QUOTES,
  positions, scaleLimit, sharesOfHundred, shareText, SymbolCloses, symbolLabels, VisualsContext,
} from '../../src/panel/visualModels';
import { VisualData, VisualId, VisualItem, VISUALS } from '../../src/panel/visuals';
import { FetchedData, PortfolioSnapshot } from '../../src/portfolio/controller';
import { Settings } from '../../src/settings';
import { marketGroup, PortfolioGroup, symbolKey } from '../../src/symbols';
import { DailyClose, HistorySpan, Holding, Market } from '../../src/types';

const ALL = VISUALS.map((v) => v.id);
const MINUS_ONE_PERCENT: [number, number] = [99, 100];

interface Input {
  holdings: Holding[];
  prices?: (h: Holding) => [number, number] | undefined;
  settings?: Partial<Settings>;
  data?: Partial<FetchedData>;
  loading?: boolean;
  group?: PortfolioGroup;
  /** Daily closes by holding; undefined = that symbol failed. Omit for "still loading". */
  series?: (h: Holding) => DailyClose[] | undefined;
  errors?: string[];
  span?: HistorySpan;
  usdInr?: number;
  loadedAt?: number;
}

function context(s: PortfolioSnapshot, group: PortfolioGroup): VisualsContext {
  const rows = s.holdings.filter((r) => marketGroup(r.holding.market) === group);
  return { group, rows, base: s.baseCurrency, hideAmounts: s.hideAmounts, fxRate: s.fxRate, quotesLoading: s.loading };
}

function build(ids: readonly VisualId[], i: Input): VisualItem[] {
  const c = context(snapshot(i.holdings, i.prices ?? (() => [110, 100]), i.settings, i.data, i.loading), i.group ?? 'stocks');
  const span = i.span ?? '3mo';
  let history: HistoryModels | undefined;
  if (i.series) {
    const holdings = c.rows.map((r) => r.holding);
    const map = new Map<string, SymbolCloses>();
    for (const h of holdings) {
      const series = i.series(h);
      if (series) map.set(symbolKey(h), { closes: series, span });
    }
    const usdInr = 'usdInr' in i ? i.usdInr : 80;
    history = new HistoryModels({ group: c.group, holdings, base: c.base, hideAmounts: c.hideAmounts, fxRate: c.fxRate, history: { closes: map, usdInr, errors: i.errors ?? [], loadedAt: i.loadedAt } });
  }
  return buildVisualItems(ids, c, history, span === '3mo');
}

type Kind = VisualData['kind'];
type DataOf<K extends Kind> = Extract<VisualData, { kind: K }>;

/** The data of one ready visual. */
function data<K extends Kind>(id: VisualId, kind: K, input: Input): DataOf<K> {
  const [item] = build([id], input);
  assert.ok(item.status === 'ready', `${id}: ${JSON.stringify(item)}`);
  assert.strictEqual(item.data.kind, kind);
  return item.data as DataOf<K>;
}

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

/** S1..Sn on the NSE, quantity 1, bought at 100. */
const many = (n: number) => Array.from({ length: n }, (_, i) => hold(`S${i + 1}`, 'NSE', 1, 100));
/** S1 is worth n x 10, ... Sn 10. */
const descending = (n: number) => (h: Holding): [number, number] => {
  const v = (n + 1 - Number(h.symbol.slice(1))) * 10;
  return [v, v];
};

describe('visual models: shared rules', () => {
  it('combines two lots of a symbol', () => {
    const holdings = [hold('AAPL', 'US', 1, 100), hold('TCS', 'NSE', 10, 100), hold('AAPL', 'US', 3, 90)];
    const [aapl, tcs] = positions(context(snapshot(holdings, () => [110, 100]), 'stocks'));
    assert.deepStrictEqual([aapl.label, aapl.order, aapl.value, aapl.invested, aapl.pl], ['AAPL', 0, 35200, 29600, 5600]); // 4 x 110 x 80; (100 + 270) x 80
    near(aapl.dayPercent, 10);
    assert.deepStrictEqual([tcs.label, tcs.value], ['TCS', 1100]);
    assert.deepStrictEqual(data('donut', 'pie', { holdings }).slices.map((s) => s.label), ['AAPL', 'TCS']);
    assert.strictEqual(data('pl', 'bars', { holdings }).rows[0].text, '+₹5,600.00');
    assert.strictEqual(data('mix', 'stack', { holdings, series: () => closes([['2026-10-26', 100], ['2026-10-27', 110]]) }).layers.length, 2);
  });

  it('names the market when two markets hold the same symbol', () => {
    const holdings = [hold('TCS', 'NSE'), hold('TCS.BO', 'BSE'), hold('INFY', 'NSE'), hold('INFY', 'NSE', 2)];
    assert.deepStrictEqual([...symbolLabels(holdings).values()], ['TCS (NSE)', 'TCS (BSE)', 'INFY']);
    assert.deepStrictEqual(data('donut', 'pie', { holdings }).slices.map((s) => s.label).sort(), ['INFY', 'TCS (BSE)', 'TCS (NSE)']);
  });

  it('leaves out holdings without a quote or without the rate they need', () => {
    const holdings = [hold('A', 'NSE'), hold('B', 'NSE'), hold('AAPL', 'US')];
    const prices = (h: Holding): [number, number] | undefined => (h.symbol === 'B' ? undefined : [110, 100]);
    assert.deepStrictEqual(positions(context(snapshot(holdings, prices), 'stocks')).map((p) => p.label), ['A', 'AAPL']);
    const noRate = { holdings, prices, data: { fx: undefined } };
    for (const id of ['donut', 'pl', 'market', 'map', 'profitPie'] as const) {
      const [item] = build([id], noRate);
      assert.ok(item.status === 'ready');
      assert.ok(!JSON.stringify(item).includes('AAPL') && !/NaN|Infinity|null/.test(JSON.stringify(item)), id);
    }
    assert.deepStrictEqual(data('stats', 'stats', { ...noRate, series: () => undefined }).stats.slice(4).map((s) => s.value), ['100.0%', '1 of 1']);
  });

  it('says so when there are no quotes: loading, or none', () => {
    const none = { holdings: [hold('A', 'NSE')], prices: () => undefined };
    assert.deepStrictEqual(build(['donut'], { ...none, loading: true }), [{ id: 'donut', status: 'loading', message: LOADING_QUOTES }]);
    assert.deepStrictEqual(build(['pl'], none), [{ id: 'pl', status: 'message', message: NO_QUOTES }]);
  });

  it('keeps colours when prices reorder the holdings', () => {
    const holdings = many(5);
    const colours = (prices: (h: Holding) => [number, number]) => {
      const slices = data('donut', 'pie', { holdings, prices }).slices;
      return { order: slices.map((s) => s.label), byLabel: Object.fromEntries(slices.map((s) => [s.label, s.color])) };
    };
    const before = colours(descending(5));
    const after = colours((h) => [Number(h.symbol.slice(1)) * 10, 1]);
    assert.deepStrictEqual(before.order, ['S1', 'S2', 'S3', 'S4', 'S5']);
    assert.deepStrictEqual(after.order, ['S5', 'S4', 'S3', 'S2', 'S1']);
    assert.deepStrictEqual(before.byLabel, { S1: 0, S2: 1, S3: 2, S4: 3, S5: 4 });
    assert.deepStrictEqual(after.byLabel, before.byLabel);
  });

  it('largest breaks ties by list order', () => {
    const items = [3, 0, 2, 1].map((order) => ({ order }));
    const { named, rest } = largest(items, () => 1, 2);
    assert.deepStrictEqual(named.map((n) => n.order), [0, 1]);
    assert.deepStrictEqual(rest.map((r) => r.order), [2, 3]);
  });

  it('cardColors: the colours of the view, and for any other holding one the card does not use', () => {
    const named = (...keys: string[]) => keys.map((key) => ({ key, order: Number(key.slice(1)) }));
    const view = new Map([['S1', 0], ['S2', 1], ['S3', 2], ['S4', 3], ['S5', 4], ['S6', 5]]);
    assert.deepStrictEqual([...cardColors(named('S6', 'S2'), view)], [['S6', 5], ['S2', 1]]);
    assert.deepStrictEqual([...cardColors(named('S9', 'S6', 'S8', 'S1', 'S7', 'S3'), view)].sort(), [['S1', 0], ['S3', 2], ['S6', 5], ['S7', 1], ['S8', 3], ['S9', 4]]);
    assert.deepStrictEqual([...cardColors(named('S9', 'S7'), new Map())].sort(), [['S7', 0], ['S9', 1]]);
  });

  it('sharesOfHundred: one decimal, exactly 100 in all, each within 0.1 of the truth', () => {
    assert.deepStrictEqual(sharesOfHundred([1, 1, 1]), [33.4, 33.3, 33.3]);
    assert.deepStrictEqual(sharesOfHundred([5]), [100]);
    assert.deepStrictEqual(sharesOfHundred([0, 0]), [0, 0]);
    for (let n = 1; n <= 7; n++) {
      const values = Array.from({ length: n }, (_, i) => ((i + 1) * 7919) % 97);
      const total = values.reduce((a, b) => a + b, 0);
      const shares = sharesOfHundred(values);
      assert.strictEqual(shares.reduce((a, s) => a + Math.round(s * 10), 0), 1000);
      shares.forEach((s, i) => assert.ok(Math.abs(s - (values[i] / total) * 100) < 0.1 && s === Number(s.toFixed(1))));
    }
  });

  it('shareText', () => {
    assert.deepStrictEqual([0, 0.04, 0.05, 34.66, 100].map(shareText), ['0.0%', '<0.1%', '0.1%', '34.7%', '100.0%']);
  });
});

describe('visual models: quotes', () => {
  it('donut: exactly six holdings are all named, a seventh makes "Other"', () => {
    const six = data('donut', 'pie', { holdings: many(6), prices: descending(6) });
    assert.deepStrictEqual(six.slices.map((s) => [s.label, s.color]), [['S1', 0], ['S2', 1], ['S3', 2], ['S4', 3], ['S5', 4], ['S6', 5]]);
    assert.strictEqual(six.slices[0].shareText, '28.6%'); // 60 of 210
    assert.deepStrictEqual(six.center, ['₹210.00', '6 holdings']);

    const eight = data('donut', 'pie', { holdings: many(8), prices: descending(8) });
    assert.strictEqual(eight.slices.length, 7);
    const other = eight.slices[6];
    assert.deepStrictEqual([other.label, other.color, other.shareText], ['Other', -1, '8.3%']); // 20 + 10 of 360
    assert.strictEqual(other.title, 'Other (S7, S8): 8.3% · ₹30.00');
    assert.deepStrictEqual(eight.slices.map((s) => s.share), [22.2, 19.4, 16.7, 13.9, 11.1, 8.3, 8.3], 'as displayed');
    assert.strictEqual(data('donut', 'pie', { holdings: many(7), prices: descending(7) }).slices[6].title, 'Other (S7): 3.6% · ₹10.00');
  });

  it('donut with one holding', () => {
    const d = data('donut', 'pie', { holdings: many(1) });
    assert.deepStrictEqual([d.hole, d.slices.length, d.slices[0].share, d.center], [true, 1, 100, ['₹110.00', '1 holding']]);
  });

  it('market: fixed colours per exchange; coins in Crypto', () => {
    const holdings = [hold('A', 'NSE', 8), hold('B', 'BSE', 8), hold('AAPL', 'US', 0.1), hold('BTC', 'CRYPTO'), hold('ETH', 'CRYPTO')];
    const d = data('market', 'pie', { holdings }); // 880, 880 and 0.1 x 110 x 80 = 880
    assert.deepStrictEqual(d.slices.map((s) => [s.label, s.color, s.shareText]), [['US', 0, '33.3%'], ['NSE', 1, '33.3%'], ['BSE', 2, '33.3%']]);
    assert.deepStrictEqual(data('market', 'pie', { holdings: holdings.slice(0, 1) }).slices.map((s) => [s.label, s.color]), [['NSE', 1]]);
    assert.deepStrictEqual(data('market', 'pie', { holdings, group: 'crypto' }).slices.map((s) => s.label), ['BTC', 'ETH']);
  });

  it('pl: best to worst; twelve bars, the thirteenth makes "Other (n)"', () => {
    const holdings = [hold('UP', 'NSE', 1, 100), hold('DOWN', 'NSE', 1, 200), hold('FLAT', 'NSE', 1, 110), hold('TOP', 'NSE', 1, 50)];
    assert.deepStrictEqual(data('pl', 'bars', { holdings }).rows.map((r) => [r.label, r.text, r.tone]), [
      ['TOP', '+₹60.00', 'gain'],
      ['UP', '+₹10.00', 'gain'],
      ['FLAT', '+₹0.00', 'neutral'],
      ['DOWN', '-₹90.00', 'loss'],
    ]);
    const twelve = data('pl', 'bars', { holdings: many(12), prices: descending(12) }).rows;
    assert.deepStrictEqual([twelve.length, twelve.some((r) => r.label.startsWith('Other'))], [12, false]);
    assert.strictEqual(data('pl', 'bars', { holdings: many(13), prices: descending(13) }).rows[12].label, 'Other (1)');
    const fourteen = data('pl', 'bars', { holdings: many(14), prices: descending(14) }).rows;
    assert.strictEqual(fourteen.length, 13);
    assert.deepStrictEqual([fourteen[12].label, fourteen[12].value, fourteen[12].title], ['Other (2)', -170, 'Other (2): -₹170.00 (-85.00%)']); // 20 + 10 - 200
  });

  it('all losses: pl is all red and the profit pie has nothing to show', () => {
    const input = { holdings: many(3), prices: () => MINUS_ONE_PERCENT };
    assert.ok(data('pl', 'bars', input).rows.every((r) => r.tone === 'loss'));
    assert.deepStrictEqual(build(['profitPie'], input), [{ id: 'profitPie', status: 'message', message: NO_PROFIT }]);
    assert.strictEqual(data('stats', 'stats', { ...input, series: () => undefined }).stats[5].value, '0 of 3');
  });

  it('profitPie: only winners after combining lots, with the losses in a note', () => {
    const holdings = [
      hold('A', 'NSE', 1, 80), // +30
      hold('B', 'NSE', 1, 100), // +10
      hold('C', 'NSE', 1, 90), // +20 and -40 = -20
      hold('C', 'NSE', 1, 150),
    ];
    const d = data('profitPie', 'pie', { holdings });
    assert.deepStrictEqual(d.slices.map((s) => [s.label, s.shareText]), [['A', '75.0%'], ['B', '25.0%']]);
    assert.deepStrictEqual(d.notes, ['Gains +₹40.00', 'Losses not in the pie: -₹20.00']);
    assert.strictEqual(d.slices[0].title, 'A: 75.0% of gains · +₹30.00');
    assert.deepStrictEqual(data('profitPie', 'pie', { holdings: holdings.slice(0, 2) }).notes, ['Gains +₹40.00']);
    assert.deepStrictEqual(data('profitPie', 'pie', { holdings, settings: { hideAmounts: true } }).notes, ['Holdings at a loss are not in the pie.']);
  });

  it('map: twelve tiles, then "Other (n)" with the value-weighted change', () => {
    assert.strictEqual(data('map', 'map', { holdings: many(12), prices: descending(12) }).tiles.length, 12);
    const prices = (h: Holding): [number, number] => (h.symbol === 'S13' ? [30, 25] : h.symbol === 'S14' ? [10, 12.5] : [100, 100]);
    const { tiles } = data('map', 'map', { holdings: many(14), prices });
    assert.strictEqual(tiles.length, 13);
    assert.deepStrictEqual([tiles[12].label, tiles[12].text], ['Other (2)', '+10.00%']); // (30 x 20% - 10 x 20%) / 40
    assert.deepStrictEqual(tiles.map((t) => t.share), [...Array(12).fill(8.1), 3.2]); // 100 and 40 of 1240
  });
});

/** Wed 21 Oct to Wed 4 Nov 2026, with Tue 3 Nov a holiday. */
const WEEKS: Array<[string, number]> = [
  ['2026-10-21', 100], // Wed, the reference
  ['2026-10-22', 101], // Thu +1%
  ['2026-10-23', 101],
  ['2026-10-26', 101],
  ['2026-10-27', 101],
  ['2026-10-28', 101],
  ['2026-10-29', 104.03], // Thu +3%
  ['2026-10-30', 104.03],
  ['2026-11-02', 104.03],
  ['2026-11-04', 93.627], // Wed -10%
];

describe('visual models: history', () => {
  const one = [hold('A', 'NSE', 2, 100)];
  const weeks = { holdings: one, series: () => closes(WEEKS) };

  it('are "loading" until the history is there; quarter visuals until a quarter is', () => {
    assert.deepStrictEqual(build(['stats', 'calendar'], { holdings: one }).map((i) => [i.status, 'message' in i && i.message]), [
      ['loading', LOADING_HISTORY],
      ['loading', LOADING_HISTORY],
    ]);
    const month = build(ALL.slice(5), { ...weeks, span: '1mo' });
    assert.deepStrictEqual(month.map((i) => `${i.id} ${i.status}`), ['stats ready', 'daily ready', 'mix ready', 'calendar loading', 'weekday loading', 'spark ready']);
  });

  it('stats: six figures', () => {
    const { stats } = data('stats', 'stats', weeks);
    assert.deepStrictEqual(stats, [
      { label: 'Best day', value: '+3.00%', note: '29 Oct', tone: 'gain' },
      { label: 'Worst day', value: '-10.00%', note: '4 Nov', tone: 'loss' },
      { label: 'Days up', value: '2 of 9', note: 'since 21 Oct' },
      { label: 'Deepest dip', value: '-10.00%', note: 'from peak', tone: 'loss' },
      { label: 'Largest holding', value: '100.0%', note: 'A' },
      { label: 'In profit', value: '1 of 1', note: 'holding' },
    ]);
  });

  it('stats: no dip is an untinted zero', () => {
    const { stats } = data('stats', 'stats', { holdings: one, series: () => closes([['2026-10-26', 100], ['2026-10-27', 101]]) });
    assert.deepStrictEqual(stats[3], { label: 'Deepest dip', value: '0.00%', note: 'from peak', tone: undefined });
  });

  it('stats: when all history failed or is too short, the last two figures still show', () => {
    const holdings = [hold('A', 'NSE', 3, 100), hold('B', 'NSE', 1, 200)];
    for (const series of [() => undefined, () => closes([['2026-10-27', 100]])]) {
      const { stats } = data('stats', 'stats', { holdings, series, errors: ['NSE:A: HTTP 500'] });
      assert.deepStrictEqual(stats.map((s) => s.value), ['--', '--', '--', '--', '75.0%', '1 of 2']);
      assert.strictEqual(stats[4].note, 'A');
    }
  });

  it('all history failed: a message on the others, by cause', () => {
    const ids: VisualId[] = ['daily', 'mix', 'calendar', 'weekday', 'spark'];
    const messages = (errors: string[]) => new Set(build(ids, { holdings: one, series: () => undefined, errors }).map((i) => `${i.status} ${'message' in i && i.message}`));
    assert.deepStrictEqual([...messages(['NSE:A: HTTP 500'])], [`message ${FAILED_HISTORY}`]);
    assert.deepStrictEqual([...messages([])], [`message ${NO_HISTORY}`]);
  });

  it('one failed holding is left out and the rest is drawn', () => {
    const holdings = [hold('A', 'NSE', 1, 100), hold('BAD', 'NSE', 1, 100), hold('C', 'NSE', 1, 100)];
    const input = { holdings, series: (h: Holding) => (h.symbol === 'BAD' ? undefined : closes(WEEKS)), errors: ['NSE:BAD: HTTP 500'] };
    assert.ok(build(ALL, input).every((i) => i.status === 'ready'));
    const mix = data('mix', 'stack', input);
    assert.deepStrictEqual(mix.layers.map((l) => [l.label, l.color]), [['A', 0], ['C', 2]], 'the colours of the donut, which has BAD');
    assert.deepStrictEqual(Object.keys(data('spark', 'spark', input).rows), [holdings[0].id, holdings[2].id]);
    assert.strictEqual(data('daily', 'columns', input).columns[0].text, '+₹2.00'); // 2 x 1
  });

  it('daily: money with its percent, or percent alone when amounts are hidden', () => {
    const shown = data('daily', 'columns', weeks);
    assert.deepStrictEqual(shown.columns[0], { label: '22 Oct', value: 2, text: '+₹2.00', title: 'Thu, 22 Oct 2026: +₹2.00 (+1.00%)' });
    assert.deepStrictEqual([shown.axis, shown.labelAll, shown.columns.length], [{ kind: 'money', symbol: '₹', locale: 'en-IN' }, false, 9]);
    const hidden = data('daily', 'columns', { ...weeks, settings: { hideAmounts: true } });
    assert.deepStrictEqual(hidden.columns[0], { label: '22 Oct', value: 1, text: '+1.00%', title: 'Thu, 22 Oct 2026: +1.00%' });
    assert.deepStrictEqual(hidden.axis, { kind: 'percent' });
  });

  it('daily covers thirty days of a longer history', () => {
    const series = () => datesEndingAt('2026-10-27', 92).map((date) => ({ date, close: 100 }));
    const { columns } = data('daily', 'columns', { holdings: one, series });
    assert.deepStrictEqual([columns[0].label, columns[columns.length - 1].label, columns.length], ['28 Sept', '27 Oct', 22]);
  });

  it('mix: six layers, then "Other"; hidden amounts give shares that add up to 100', () => {
    const series = (h: Holding) => [90, 100].map((close, i) => ({ date: `2026-10-${26 + i}`, close: close * Number(h.symbol.slice(1)) }));
    assert.deepStrictEqual(data('mix', 'stack', { holdings: many(6), series }).layers.map((l) => l.color).sort(), [0, 1, 2, 3, 4, 5]);
    const shown = data('mix', 'stack', { holdings: many(8), series });
    assert.deepStrictEqual(shown.layers.map((l) => l.label), ['S8', 'S7', 'S6', 'S5', 'S4', 'S3', 'Other']);
    assert.deepStrictEqual([shown.layers[6].color, shown.layers[6].values], [-1, [270, 300]]); // S1 + S2
    assert.deepStrictEqual([shown.labels, shown.titles[0]], [['26 Oct', '27 Oct'], 'Mon, 26 Oct 2026']);
    const hidden = data('mix', 'stack', { holdings: many(8), series, settings: { hideAmounts: true } });
    for (const d of [0, 1]) near(hidden.layers.reduce((a, l) => a + l.values[d], 0), 100);
  });

  it('a period is named by its start when the data starts more than about five days late', () => {
    const labels = (from: string, buyDate?: string) => {
      const input: Input = { holdings: [hold('A', 'NSE', 1, 100, buyDate)], series: () => datesEndingAt('2026-10-27', 60).filter((d) => d >= from).map((date, i) => ({ date, close: 100 + i })) };
      return [data('stats', 'stats', input).stats[2].note, Object.values(data('spark', 'spark', input).rows)[0].title.replace(/^.*% /, '')];
    };
    // The 30 days start on 28 Sep.
    assert.deepStrictEqual(labels('2026-09-01'), ['last 30 days', 'over 30 days']);
    assert.deepStrictEqual(labels('2026-10-02'), ['last 30 days', 'over 30 days']);
    assert.deepStrictEqual(labels('2026-10-03'), ['since 5 Oct', 'since 5 Oct']); // the 3rd is a Saturday
    assert.deepStrictEqual(labels('2026-10-22'), ['since 22 Oct', 'since 22 Oct']); // 4 days of history
    assert.deepStrictEqual(labels('2026-09-01', '2026-10-21'), ['since 21 Oct', 'over 30 days'], 'owned for a week; the price line is still a month');
  });

  it('calendar: weeks from Monday, holidays empty, each month named once', () => {
    const cal = data('calendar', 'calendar', weeks);
    assert.deepStrictEqual(cal.rows, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    assert.deepStrictEqual(cal.weeks.map((w) => w.month), ['Oct', undefined, 'Nov']);
    assert.deepStrictEqual(
      cal.weeks.map((w) => w.days.map((d) => d && Math.round(d.value * 100) / 100)),
      [
        [null, null, null, 1, 0],
        [0, 0, 0, 3, 0],
        [0, null, -10, null, null],
      ],
    );
    assert.strictEqual(cal.weeks[2].days[2]!.title, 'Wed, 4 Nov 2026: -10.00% (-₹20.81)'); // 2 x 10.403
    assert.strictEqual(cal.max, 10); // the ninth of nine values
  });

  it('calendar and weekday have seven days in Crypto', () => {
    const input = { holdings: [hold('BTC', 'CRYPTO')], group: 'crypto' as const, series: () => datesEndingAt('2026-10-27', 92, true).map((date, i) => ({ date, close: 100 + i })) };
    const cal = data('calendar', 'calendar', input);
    assert.deepStrictEqual(cal.rows, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    assert.strictEqual(cal.weeks.flatMap((w) => w.days).filter(Boolean).length, 91);
    const week = data('weekday', 'columns', input);
    assert.strictEqual(week.columns.length, 7);
    assert.ok(week.columns.every((c) => c.title.endsWith('over 13 days')));
  });

  it('weekday: the mean percent of each day, also with amounts shown', () => {
    const { columns, axis, labelAll } = data('weekday', 'columns', weeks);
    assert.deepStrictEqual(columns.map((c) => [c.label, c.text]), [['Mon', '0.00%'], ['Tue', '0.00%'], ['Wed', '-5.00%'], ['Thu', '+2.00%'], ['Fri', '0.00%']]);
    assert.strictEqual(columns[3].title, 'Thursdays: +2.00% on average over 2 days'); // (1 + 3) / 2
    assert.strictEqual(columns[1].title, 'Tuesdays: 0.00% on average over 1 day');
    assert.deepStrictEqual([axis, labelAll], [{ kind: 'percent' }, true]);
    const short = data('weekday', 'columns', { holdings: one, series: () => closes(WEEKS.slice(0, 2)) });
    assert.deepStrictEqual(short.columns[0], { label: 'Mon', value: 0, text: '--', title: 'No Mondays in this period' });
  });

  it('scaleLimit: a round limit over about 90% of the days', () => {
    assert.strictEqual(scaleLimit([]), 0.5);
    assert.strictEqual(scaleLimit([0.1, -0.5]), 0.5);
    assert.strictEqual(scaleLimit([0.51]), 1);
    assert.strictEqual(scaleLimit([-2.5]), 3);
    assert.strictEqual(scaleLimit([...Array(9).fill(1), 50]), 1, 'one outlier in ten does not count');
    assert.strictEqual(scaleLimit([...Array(8).fill(1), -4, 50]), 5);
    assert.strictEqual(scaleLimit([80]), 20);
  });

  it('spark: a line per row, normalised, for thirty days; a flat or missing series is safe', () => {
    const holdings = [hold('A', 'NSE', 1), hold('A', 'NSE', 2), hold('FLAT', 'US'), hold('ONE', 'NSE')];
    const series = (h: Holding) =>
      h.symbol === 'A'
        ? closes([['2026-08-01', 9999], ['2026-10-23', 200], ['2026-10-26', 180], ['2026-10-27', 190]])
        : h.symbol === 'FLAT'
          ? closes([['2026-10-26', 5], ['2026-10-27', 5]])
          : closes([['2026-10-27', 5]]);
    const { rows } = data('spark', 'spark', { holdings, series, usdInr: undefined, data: { fx: undefined } });
    assert.deepStrictEqual(Object.keys(rows), holdings.slice(0, 3).map((h) => h.id));
    assert.deepStrictEqual(rows[holdings[0].id], { points: [1, 0, 0.5], up: false, title: 'A: -5.00% since 23 Oct' });
    assert.deepStrictEqual(rows[holdings[1].id], rows[holdings[0].id]);
    assert.deepStrictEqual(rows[holdings[2].id], { points: [0.5, 0.5], up: true, title: 'FLAT: 0.00% since 26 Oct' });
  });

  it('a holding needing a missing rate is left out of the money visuals', () => {
    const holdings = [hold('A', 'NSE'), hold('AAPL', 'US')];
    const input = { holdings, series: () => closes(WEEKS), usdInr: undefined, data: { fx: undefined } };
    assert.deepStrictEqual(data('mix', 'stack', input).layers.map((l) => l.label), ['A']);
    assert.strictEqual(data('daily', 'columns', input).columns[0].value, 1);
  });
});

/** Every string and number anywhere in a value, with its path. */
function leaves(value: unknown, path = ''): Array<[string, string | number]> {
  if (typeof value === 'string' || typeof value === 'number') return [[path, value]];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([k, v]) => leaves(v, `${path}/${k}`));
}

describe('visual models: whole-model checks', () => {
  // Quantities, prices and so every amount are above 1000; shares, percents, counts, dates and colours are all far below.
  const stocks = Array.from({ length: 14 }, (_, i) => hold(`N${'ABCDEFGHIJKLMN'[i]}`, i % 3 === 2 ? 'US' : i % 3 === 1 ? 'BSE' : 'NSE', 1234.5 + i * 111, 4321.5 + i * 37, i === 4 ? '2026-10-14' : undefined, `id-${'abcdefghijklmn'[i]}`));
  const coins = [hold('BTC', 'CRYPTO', 1717.25, 3543.5, undefined, 'btc'), hold('ETH', 'CRYPTO', 1919.75, 8642.5, undefined, 'eth')];
  const holdings = [...stocks, ...coins, hold('NA', 'NSE', 1500.5, 5000.5, undefined, 'lot')];
  const wave = (h: Holding, i: number) => 5000 + ((i * 7 + h.symbol.charCodeAt(1)) % 13) * 40;
  const LIMIT = 1000;

  function posted(settings: Partial<Settings>, group: PortfolioGroup) {
    const input: Input = {
      holdings,
      settings,
      group,
      prices: (h) => (h.symbol === 'NB' ? undefined : [wave(h, 91), wave(h, 90)]),
      series: (h) => datesEndingAt('2026-10-27', 92, h.market === 'CRYPTO').map((date, i) => ({ date, close: wave(h, i) })),
    };
    const items = build(ALL, input);
    assert.ok(items.every((i) => i.status === 'ready'));
    const s = snapshot(holdings, input.prices!, settings);
    return buildPanelModel(s, { view: group, visuals: { layout: ALL, items } }).visuals;
  }

  /** Anything that is, or contains, a currency sign or a number of an amount's size (the year in dates aside). */
  function leaks(value: unknown): string[] {
    return leaves(value)
      .filter(([, v]) => {
        if (typeof v === 'number') return Math.abs(v) >= LIMIT;
        const numbers = v.replace(/\b2026\b/g, '').match(/\d[\d,]*(\.\d+)?/g) ?? [];
        return /[₹$]/.test(v) || numbers.some((n) => Number(n.replace(/,/g, '')) >= LIMIT);
      })
      .map(([path, v]) => `${path}: ${v}`);
  }

  for (const group of ['stocks', 'crypto'] as const) {
    for (const baseCurrency of ['INR', 'USD'] as const) {
      it(`hidden amounts: no money, price or quantity anywhere (${group}, ${baseCurrency})`, () => {
        const model = posted({ hideAmounts: true, baseCurrency }, group);
        assert.strictEqual(model.items.length, ALL.length);
        assert.deepStrictEqual(leaks(model), []);
      });

      it(`the check finds the amounts when they are shown (${group}, ${baseCurrency})`, () => {
        const model = posted({ hideAmounts: false, baseCurrency }, group);
        const leaking = model.items.filter((i) => leaks(i).length > 0).map((i) => i.id);
        assert.deepStrictEqual(leaking, ['donut', 'market', 'pl', 'profitPie', 'map', 'daily', 'mix', 'calendar']);
      });
    }
  }

  it('odd input never produces NaN or Infinity, and survives JSON', () => {
    const odd: Input[] = [
      { holdings: [hold('A', 'NSE', 1, 0)], series: () => closes([['2026-10-26', 0], ['2026-10-27', 5]]) },
      { holdings: [hold('A', 'NSE', 1, 5)], series: () => closes([['2026-10-26', 5], ['2026-10-27', 0]]) },
      { holdings: [hold('A', 'NSE', 1, 5)], prices: () => [0, 0], series: () => [] },
      { holdings: [hold('A', 'US', 1e-9, 1e-9)], prices: () => [1e-9, 0], series: () => closes([['2026-10-27', 1e-9]]) },
      { holdings: [hold('A', 'US')], data: { fx: { rate: 0, stale: false } }, usdInr: 0, series: () => closes(WEEKS) },
      { holdings: [], series: () => undefined },
    ];
    for (const input of odd) {
      for (const hideAmounts of [false, true]) {
        const items = build(ALL, { ...input, settings: { hideAmounts } });
        for (const [path, v] of leaves(items)) assert.ok(typeof v === 'number' ? Number.isFinite(v) : !/NaN|Infinity|undefined/.test(v), `${path}: ${v}`);
      }
    }
  });
});

describe('visual models: the same colour on every card', () => {
  /** Colour by label on each card of one view. */
  function cards(input: Input): Record<string, Record<string, number>> {
    const ids: VisualId[] = input.group === 'crypto' ? ['donut', 'market', 'profitPie', 'mix'] : ['donut', 'profitPie', 'mix'];
    return Object.fromEntries(
      build(ids, input).map((i) => {
        assert.ok(i.status === 'ready' && (i.data.kind === 'pie' || i.data.kind === 'stack'));
        const parts: Array<{ label: string; color: number }> = i.data.kind === 'pie' ? i.data.slices : i.data.layers;
        return [i.id, Object.fromEntries(parts.filter((p) => p.label !== 'Other').map((p) => [p.label, p.color]))];
      }),
    );
  }

  it('three holdings, the first at a loss (the profit pie used to start its colours afresh)', () => {
    const got = cards({ holdings: [hold('ITC', 'NSE', 10, 900), hold('TCS', 'NSE', 10, 100), hold('LT', 'NSE', 10, 100)], prices: () => [400, 400], series: () => closes(WEEKS) });
    assert.deepStrictEqual(got, { donut: { ITC: 0, TCS: 1, LT: 2 }, profitPie: { TCS: 1, LT: 2 }, mix: { ITC: 0, TCS: 1, LT: 2 } });
  });

  for (const group of ['stocks', 'crypto'] as const) {
    it(`2 to 14 holdings in any order (${group})`, () => {
      let differing = 0;
      for (let n = 2; n <= 14; n++) {
        for (let seed = 1; seed <= 20; seed++) {
          const rank = (h: Holding, k: number) => (Number(h.symbol.slice(1)) * seed * k) % 29;
          const got = cards({
            group,
            holdings: Array.from({ length: n }, (_, i) => hold(`S${i + 1}`, group === 'crypto' ? 'CRYPTO' : 'NSE', 1, i === 0 ? 1 : 50 + ((i * seed) % 7) * 20)),
            prices: (h) => [60 + rank(h, 11) * 5, 100],
            // The last close is not the live price, so the largest layers are not always the largest holdings.
            series: (h) => closes([['2026-10-26', 100], ['2026-10-27', 60 + rank(h, 13) * 5]]),
          });
          const top = got.donut;
          for (const card of Object.values(got)) {
            const colors = Object.values(card);
            assert.ok(colors.every((c) => c >= 0 && c <= 5) && new Set(colors).size === colors.length, 'unique within the card');
            for (const label of Object.keys(card)) if (label in top) assert.strictEqual(card[label], top[label]);
            if (Object.keys(card).some((label) => !(label in top))) differing++;
          }
        }
      }
      assert.ok(differing > 50, 'cards naming holdings outside the six largest are covered');
    });
  }

  it('the mix follows the six largest holdings as they change, and nothing else', () => {
    const holdings = many(7);
    const mix = (prices: (h: Holding) => [number, number]) => {
      const [item] = build(['mix'], { holdings, prices, series: (h) => closes([['2026-10-26', 1], ['2026-10-27', 100 + Number(h.symbol.slice(1))]]) });
      assert.ok(item.status === 'ready' && item.data.kind === 'stack');
      return Object.fromEntries(item.data.layers.filter((l) => l.label !== 'Other').map((l) => [l.label, l.color]));
    };
    const before = mix(descending(7)); // the view: S1-S6; the layers: S2-S7
    assert.deepStrictEqual(before, { S2: 1, S3: 2, S4: 3, S5: 4, S6: 5, S7: 0 });
    assert.deepStrictEqual(mix((h) => (h.symbol === 'S7' ? [1, 1] : [500 + Number(h.symbol.slice(1)), 1])), before, 'reordered, same six');
    assert.deepStrictEqual(mix((h) => [Number(h.symbol.slice(1)) * 10, 1]), { S2: 0, S3: 1, S4: 2, S5: 3, S6: 4, S7: 5 }, 'S7 in, S1 out');
  });
});

describe('visual models: what hidden amounts give away', () => {
  // The validator's example: with exact shares, share / price came out as 70.0001, 7.0000, 32.9998 and 9.9999.
  const LTP: Record<string, number> = { ITC: 496.1505829895909, INFY: 1938.4490974785876, SBIN: 393.4577870546336, TCS: 486.15726568007085 };
  const holdings = [hold('TCS', 'NSE', 10, 500.5), hold('INFY', 'NSE', 7, 300.25), hold('ITC', 'NSE', 70, 333), hold('SBIN', 'NSE', 33, 1200)];
  const price = (h: Holding) => LTP[h.symbol];
  const input: Input = {
    holdings,
    prices: (h) => [price(h), price(h) * 0.987654321],
    settings: { hideAmounts: true },
    series: (h) => datesEndingAt('2026-10-27', 92).map((date, i) => ({ date, close: price(h) * (1 + ((i * 7) % 13) / 100) })),
  };
  const quantities = [10, 7, 70, 33]; // in the order of `holdings`

  /** The smallest whole numbers in the proportion of share / price, as the validator looked for them. */
  function recovered(shares: Record<string, number>, prices: (h: Holding) => number): number[] {
    const ratios = holdings.map((h) => shares[h.symbol] / prices(h));
    const smallest = Math.min(...ratios);
    let k = 1;
    for (; k < 500; k++) if (ratios.every((r) => Math.abs((r / smallest) * k - Math.round((r / smallest) * k)) < (2e-3 * k) / 7)) break;
    return ratios.map((r) => Math.round((r / smallest) * k));
  }

  it('dividing shares by prices no longer yields the quantities', () => {
    const exact = Object.fromEntries(holdings.map((h) => [h.symbol, h.quantity * price(h)]));
    assert.deepStrictEqual(recovered(exact, price), quantities, 'it does with exact shares');
    const byLabel = (parts: Array<{ label: string; share: number }>) => Object.fromEntries(parts.map((p) => [p.label, p.share]));
    const mix = data('mix', 'stack', input);
    const last = (h: Holding) => input.series!(h)!.slice(-1)[0].close;
    assert.notDeepStrictEqual(recovered(byLabel(data('donut', 'pie', input).slices), price), quantities);
    assert.notDeepStrictEqual(recovered(byLabel(data('map', 'map', input).tiles), price), quantities);
    for (let d = 0; d < mix.labels.length; d++) {
      const close = (h: Holding) => (d === mix.labels.length - 1 ? last(h) : input.series!(h)!.slice(-mix.labels.length)[d].close);
      const shares = Object.fromEntries(mix.layers.map((l) => [l.label, l.values[d]]));
      assert.notDeepStrictEqual(recovered(shares, close), quantities, mix.labels[d]);
    }
  });

  it('quantities in other proportions give exactly the same posted shares', () => {
    const shares = (q: number[]) => JSON.stringify(data('donut', 'pie', { ...input, holdings: holdings.map((h, i) => ({ ...h, quantity: q[i] })) }).slices.map((s) => [s.label, s.share]).sort());
    const posted = shares(quantities);
    const others = Array.from({ length: 700 }, (_, i) => quantities.map((n) => Math.round((n * (i + 1)) / 70))).filter((q) => q[2] % 70 !== 0 && shares(q) === posted);
    assert.ok(others.length > 10, `${others.length} others`);
  });

  it('every number has the decimals that are displayed', () => {
    const decimals = (n: number) => (String(n).split('.')[1] ?? '').length;
    const allowed = (path: string) => (/share$|\/2\/data\/layers\/\d+\/values/.test(path) ? 1 : 2);
    const items = build(['donut', 'map', 'mix', 'pl', 'profitPie', 'daily', 'calendar', 'weekday', 'spark', 'market'], { ...input, holdings: [...holdings, hold('AAPL', 'US', 3.21, 77.7)], prices: (h) => [(price(h) ?? 97.31), 91.7], series: (h) => input.series!(h.market === 'US' ? { ...h, symbol: 'ITC' } : h) });
    let checked = 0;
    for (const [path, v] of leaves(items)) {
      if (typeof v !== 'number') continue;
      checked++;
      assert.ok(decimals(v) <= allowed(path) && !/e/.test(String(v)), `${path}: ${v}`);
    }
    assert.ok(checked > 200);
    for (const d of [0, 1, 2]) {
      const mix = items[2];
      assert.ok(mix.status === 'ready' && mix.data.kind === 'stack');
      assert.strictEqual(mix.data.layers.reduce((a, l) => a + Math.round(l.values[d] * 10), 0), 1000, 'the layers fill the plot');
    }
  });
});

describe("visual models: '1mo' and '3mo' data give the same month figures", () => {
  const MONTH: VisualId[] = ['stats', 'daily', 'mix', 'spark'];
  const DAY = 86_400_000;
  const HOLIDAYS: Partial<Record<Market, string[]>> = {
    NSE: ['2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31', '2026-04-03', '2026-04-14', '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14', '2026-10-02', '2026-10-20', '2026-11-10', '2026-11-24', '2026-12-25'],
    US: ['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25'],
  };
  /** Hour (UTC) at which the day's bar begins, and the offset from UTC of the exchange. */
  const CLOCK: Partial<Record<Market, [number, number]>> = { NSE: [3.75, 5.5], US: [14.5, -5], CRYPTO: [0, 0] };

  /** Every bar of a market from September 2025 on, [time, close]. */
  const bars = (market: Market): Array<{ t: number; date: string; close: number }> => {
    const out = [];
    let close = 100;
    for (let t = utc('2025-09-01T00:00:00'), i = 0; t < utc('2027-01-01T00:00:00'); t += DAY, i++) {
      const date = new Date(t).toISOString().slice(0, 10);
      const dow = new Date(t).getUTCDay();
      if (market !== 'CRYPTO' && (dow === 0 || dow === 6 || HOLIDAYS[market]!.includes(date))) continue;
      close *= 1 + (((i * 7919 + market.length * 31) % 61) - 30) / 1000;
      out.push({ t: t + CLOCK[market]![0] * 3_600_000, date, close });
    }
    return out;
  };

  /** Ways Yahoo may take a month off the request time (`offset`: ms the exchange is ahead of UTC). */
  const monthBefore = (t: number, clamp: boolean): number => {
    const d = new Date(t);
    const day = d.getUTCDate();
    d.setUTCMonth(d.getUTCMonth() - 1);
    if (clamp && d.getUTCDate() !== day) d.setUTCDate(0);
    return d.getTime();
  };
  const midnight = (t: number) => Math.floor(t / DAY) * DAY;
  const STARTS: Record<string, (t: number, offset: number, market: Market) => number> = {
    'to the second': (t) => monthBefore(t, true),
    'midnight UTC, 31 March - 1 month = 3 March': (t) => midnight(monthBefore(t, false)),
    'midnight at the exchange, 31 March - 1 month = 28 February': (t, offset) => midnight(monthBefore(t + offset, true)) - offset,
    'the last session (the day after, for US stocks), as real answers do': (t, offset, market) => {
      if (market === 'CRYPTO') return midnight(monthBefore(t, true));
      const last = series[market].filter((b) => b.t <= t).pop()!;
      return monthBefore(utc(`${last.date}T00:00:00`), true) - offset + (market === 'US' ? DAY : 0);
    },
  };

  const PORTFOLIOS: Array<[string, Holding[], PortfolioGroup]> = [
    ['NSE', [hold('A', 'NSE', 3, 90)], 'stocks'],
    ['US', [hold('A', 'US', 3, 90)], 'stocks'],
    ['NSE and US, one bought in July', [hold('A', 'NSE', 3, 90), hold('B', 'US', 2, 95, '2026-07-10')], 'stocks'],
    ['crypto', [hold('C', 'CRYPTO', 3, 90)], 'crypto'],
  ];
  const series = { NSE: bars('NSE'), US: bars('US'), CRYPTO: bars('CRYPTO') } as Record<Market, ReturnType<typeof bars>>;

  /** Days of 2026 on which some month visual differs between the spans. */
  function differing(holdings: Holding[], group: PortfolioGroup, start: (t: number, offset: number, market: Market) => number, cut: boolean): number {
    let days = 0;
    for (let day = 0; day < 365; day++) {
      const at = utc('2026-01-01T00:00:00') + day * DAY + ((day * 7) % 24) * 3_600_000 + 600_000; // another hour each day
      const items = (['1mo', '3mo'] as const).map((span) =>
        JSON.stringify(
          build(MONTH, {
            holdings,
            group,
            span,
            loadedAt: cut ? at : undefined,
            series: (h) => {
              const from = span === '1mo' ? start(at, CLOCK[h.market]![1] * 3_600_000, h.market) : at - 92 * DAY;
              return series[h.market].filter((b) => b.t >= from && b.t <= at).map(({ date, close }) => ({ date, close }));
            },
          }),
        ),
      );
      if (items[0] !== items[1]) days++;
    }
    return days;
  }

  for (const [name, holdings, group] of PORTFOLIOS) {
    it(`every day of 2026: ${name}`, () => {
      for (const [rule, start] of Object.entries(STARTS)) assert.strictEqual(differing(holdings, group, start, true), 0, rule);
    });
  }

  it('without the cut they would differ', () => {
    const [, holdings, group] = PORTFOLIOS[1];
    assert.ok(differing(holdings, group, STARTS['to the second'], false) > 100);
  });
});
