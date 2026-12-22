import * as assert from 'assert';
import { buildChartModel, chartRuns } from '../../src/panel/chartModel';
import { HistorySeries } from '../../src/portfolio/controller';

function series(overrides: Partial<HistorySeries> = {}): HistorySeries {
  return {
    range: '30D',
    baseCurrency: 'INR',
    hideAmounts: false,
    points: [
      { date: '2026-10-12', value: 100000, invested: 90000, pnl: 10000, pnlPercent: 11.11 },
      { date: '2026-10-13', value: 101500.5, invested: 90000, pnl: 11500.5, pnlPercent: 12.78 },
      { date: '2026-10-14', value: 99000, invested: 90000, pnl: 9000, pnlPercent: 10 },
    ],
    errors: [],
    ...overrides,
  };
}

describe('buildChartModel', () => {
  it('plots value with INR formatting when amounts are shown', () => {
    const m = buildChartModel(series(), 'k');
    assert.strictEqual(m.mode, 'value');
    assert.strictEqual(m.key, 'k');
    assert.deepStrictEqual(m.values, [100000, 101500.5, 99000]);
    assert.deepStrictEqual(m.labels, ['12 Oct', '13 Oct', '14 Oct']);
    assert.strictEqual(m.tooltipTitles[0], 'Mon, 12 Oct 2026');
    assert.deepStrictEqual(m.tooltips[1], ['Value: ₹1,01,500.50', 'P/L: +₹11,500.50 (+12.78%)']);
    assert.deepStrictEqual(m.axis, { kind: 'money', symbol: '₹', locale: 'en-IN' });
    assert.ok(m.title.includes('₹') && m.title.includes('value'));
    assert.strictEqual(m.message, undefined);
  });

  it('plots P/L % and exposes no amounts when amounts are hidden', () => {
    const m = buildChartModel(series({ hideAmounts: true }), 'k');
    assert.strictEqual(m.mode, 'percent');
    assert.deepStrictEqual(m.values, [11.11, 12.78, 10]);
    assert.deepStrictEqual(m.tooltips[1], ['P/L: +12.78%']);
    assert.deepStrictEqual(m.axis, { kind: 'percent' });
    const json = JSON.stringify(m);
    assert.ok(!json.includes('₹') && !json.includes('100000') && !json.includes('1,01'));
  });

  it('gives the P/L of the last point for the dimension line, without the amount when amounts are hidden', () => {
    assert.deepStrictEqual(buildChartModel(series(), 'k').pnl, { percent: '+10.00%', amount: '+₹9,000.00' });
    assert.deepStrictEqual(buildChartModel(series({ hideAmounts: true }), 'k').pnl, { percent: '+10.00%' });
    const loss = series({ baseCurrency: 'USD' });
    loss.points = [{ date: '2026-10-14', value: 80, invested: 100, pnl: -20, pnlPercent: -20 }];
    assert.deepStrictEqual(buildChartModel(loss, 'k').pnl, { percent: '-20.00%', amount: '-$20.00' });
    assert.strictEqual(buildChartModel(series({ points: [] }), 'k').pnl, undefined);
  });

  it('uses USD formatting for a USD base', () => {
    const m = buildChartModel(series({ baseCurrency: 'USD' }), 'k');
    assert.ok(m.tooltips[0][0].startsWith('Value: $'));
    assert.strictEqual(m.axis.symbol, '$');
  });

  it('derives the trend from first vs last plotted value', () => {
    assert.strictEqual(buildChartModel(series(), 'k').trend, 'loss');
    const up = series();
    up.points = [up.points[2], up.points[1]];
    assert.strictEqual(buildChartModel(up, 'k').trend, 'gain');
    up.points = [up.points[0], { ...up.points[0], date: '2026-10-13' }];
    assert.strictEqual(buildChartModel(up, 'k').trend, 'neutral');
  });

  it('uses the invested amount per point as the break-even baseline in value mode', () => {
    const s = series();
    s.points[2] = { ...s.points[2], invested: 99500 };
    const m = buildChartModel(s, 'k');
    assert.deepStrictEqual(m.baseline, [90000, 90000, 99500]);
    // Always above the baseline until the last point, which is just below it.
    assert.strictEqual(m.runs.length, 2);
    assert.deepStrictEqual(m.runs[0], { from: 0, to: m.runs[0].to, gain: true });
    assert.ok(m.runs[0].to > 1 && m.runs[0].to < 2);
    assert.deepStrictEqual(m.runs[1], { from: m.runs[0].to, to: 2, gain: false });
  });

  it('uses 0% as the baseline in percent mode and splits the line where it crosses it', () => {
    const s = series({ hideAmounts: true });
    s.points = [-2, 2, 1, -1].map((pnlPercent, i) => ({ date: `2026-10-1${i}`, value: 0, invested: 0, pnl: 0, pnlPercent }));
    const m = buildChartModel(s, 'k');
    assert.deepStrictEqual(m.baseline, [0, 0, 0, 0]);
    assert.deepStrictEqual(m.runs, [
      { from: 0, to: 0.5, gain: false },
      { from: 0.5, to: 2.5, gain: true },
      { from: 2.5, to: 3, gain: false },
    ]);
    // The plotted line ended below where it started, yet most of it is in profit: the trend alone is not enough to colour it.
    assert.strictEqual(m.trend, 'gain');
  });

  it('keeps the baseline out of the amounts-hidden payload', () => {
    const json = JSON.stringify(buildChartModel(series({ hideAmounts: true }), 'k'));
    assert.ok(!json.includes('90000'));
  });

  it('returns a message instead of data when there are no points', () => {
    const m = buildChartModel(series({ points: [] }), 'k');
    assert.strictEqual(m.message, 'No price history available.');
    assert.deepStrictEqual(m.values, []);
  });

  it('reports failures and passes per-symbol errors through', () => {
    const m = buildChartModel(series({ points: [], errors: ['NSE:FOO: HTTP 500'] }), 'k');
    assert.strictEqual(m.message, 'Could not load price history.');
    assert.deepStrictEqual(m.errors, ['NSE:FOO: HTTP 500']);
    const partial = buildChartModel(series({ errors: ['US:BAR: timeout'] }), 'k');
    assert.strictEqual(partial.message, undefined);
    assert.deepStrictEqual(partial.errors, ['US:BAR: timeout']);
  });
});

describe('chartRuns', () => {
  it('is one run when the line never crosses the baseline', () => {
    assert.deepStrictEqual(chartRuns([1, 2, 3], [0, 0, 0]), [{ from: 0, to: 2, gain: true }]);
    assert.deepStrictEqual(chartRuns([-1, -2, -3], [0, 0, 0]), [{ from: 0, to: 2, gain: false }]);
  });

  it('handles a single point and an empty series', () => {
    assert.deepStrictEqual(chartRuns([5], [0]), [{ from: 0, to: 0, gain: true }]);
    assert.deepStrictEqual(chartRuns([-5], [0]), [{ from: 0, to: 0, gain: false }]);
    assert.deepStrictEqual(chartRuns([], []), []);
  });

  it('treats a point exactly on the baseline as a gain and crosses at the data point', () => {
    assert.deepStrictEqual(chartRuns([-1, 0, 1], [0, 0, 0]), [
      { from: 0, to: 1, gain: false },
      { from: 1, to: 2, gain: true },
    ]);
    assert.deepStrictEqual(chartRuns([1, 0, -1], [0, 0, 0]), [
      { from: 0, to: 1, gain: true },
      { from: 1, to: 2, gain: false },
    ]);
  });

  it('crosses a baseline that changes from point to point', () => {
    // Value 100 -> 100 against invested 90 -> 110: crosses halfway.
    assert.deepStrictEqual(chartRuns([100, 100], [90, 110]), [
      { from: 0, to: 0.5, gain: true },
      { from: 0.5, to: 1, gain: false },
    ]);
  });
});
