/** Day-by-day maths. Every expected number is worked out by hand in the comment beside it. */
import * as assert from 'assert';
import { closes, datesEndingAt, hold } from '../visualsHelpers';
import { DailyLot, dailyPoints, DayPoint, deepestDip, weekdayIndex } from '../../src/portfolio/daily';
import { Holding } from '../../src/types';

const lot = (holding: Holding, pairs: Array<[string, number]>, fx = 1): DailyLot => ({ holding, closes: closes(pairs), fx });

function near(actual: number | undefined, expected: number, what = ''): void {
  assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-6, `${what} expected ${expected}, got ${actual}`);
}

/** [date, total, change, percent]; change and percent undefined = none on that day. */
function check(points: DayPoint[], expected: Array<[string, number, number?, number?]>): void {
  assert.deepStrictEqual(points.map((p) => p.date), expected.map((e) => e[0]));
  points.forEach((p, i) => {
    const [date, total, change, percent] = expected[i];
    near(p.total, total, `${date} total`);
    if (change === undefined) assert.deepStrictEqual([p.change, p.percent], [undefined, undefined], date);
    else {
      near(p.change, change, `${date} change`);
      near(p.percent, percent!, `${date} percent`);
    }
  });
}

// 2026-10-05 is a Monday.
describe('dailyPoints', () => {
  it('a purchase inside the window counts from its price, so buying is not a gain', () => {
    const lots = [
      lot(hold('A', 'NSE', 10, 100), [['2026-10-05', 100], ['2026-10-06', 110], ['2026-10-07', 121]]),
      lot(hold('B', 'NSE', 5, 50, '2026-10-06'), [['2026-10-05', 40], ['2026-10-06', 52], ['2026-10-07', 52]]),
    ];
    check(dailyPoints(lots, { days: 3 }), [
      ['2026-10-05', 1000], // 10 x 100, nothing earlier to compare with
      ['2026-10-06', 1360, 110, 8.8], // A 10 x 10 = 100, B 5 x (52 - 50) = 10; 110 / (1000 + 5 x 50)
      ['2026-10-07', 1470, 110, 8.0882353], // A 10 x 11 = 110, B 0; 110 / 1360
    ]);
  });

  it('a purchase on a weekend counts from the next trading day', () => {
    const lots = [lot(hold('A', 'NSE', 10, 102, '2026-10-10'), [['2026-10-09', 100], ['2026-10-12', 105], ['2026-10-13', 110.25]])];
    check(dailyPoints(lots, { days: 10 }), [
      ['2026-10-12', 1050, 30, 2.9411765], // 10 x (105 - 102) = 30; 30 / 1020
      ['2026-10-13', 1102.5, 52.5, 5], // 10 x 5.25; 52.5 / 1050
    ]);
  });

  it('converts each lot with its own rate', () => {
    const lots = [
      lot(hold('A', 'NSE', 10, 90), [['2026-10-05', 100], ['2026-10-06', 102]]),
      lot(hold('B', 'US', 1, 5), [['2026-10-05', 10], ['2026-10-06', 9]], 80),
    ];
    const points = dailyPoints(lots, { days: 5 });
    check(points, [
      ['2026-10-05', 1800], // 1000 + 10 x 80
      ['2026-10-06', 1740, -60, -3.3333333], // +20 - 80; -60 / 1800
    ]);
    assert.deepStrictEqual(points[1].values, [1020, 720]);
  });

  it('a missing close (one market on holiday) is carried forward and the move lands on the next close', () => {
    const lots = [
      lot(hold('A', 'NSE', 1), [['2026-10-05', 100], ['2026-10-07', 103]]),
      lot(hold('B', 'US', 2), [['2026-10-05', 50], ['2026-10-06', 51], ['2026-10-07', 50]]),
    ];
    check(dailyPoints(lots, { days: 5 }), [
      ['2026-10-05', 200],
      ['2026-10-06', 202, 2, 1], // B 2 x 1; 2 / 200
      ['2026-10-07', 203, 1, 0.4950495], // A +3, B -2; 1 / 202
    ]);
  });

  it('drops a date on which every counted lot is only carried forward', () => {
    const lots = [
      lot(hold('A', 'US', 1, 20, '2026-10-07'), [['2026-10-05', 18], ['2026-10-06', 19], ['2026-10-07', 22]]),
      lot(hold('B', 'NSE', 1), [['2026-10-05', 100], ['2026-10-07', 110]]),
    ];
    check(dailyPoints(lots, { days: 5 }), [
      ['2026-10-05', 100],
      // 6 Oct: only A traded and A is not owned yet
      ['2026-10-07', 132, 12, 10], // B +10, A 22 - 20 = 2; 12 / (100 + 20)
    ]);
  });

  it('crypto has weekends, stocks do not', () => {
    const series = (everyDay: boolean) => datesEndingAt('2026-10-13', 9, everyDay).map((d, i): [string, number] => [d, 100 + i]);
    const crypto = dailyPoints([lot(hold('BTC', 'CRYPTO'), series(true))], { days: 7 });
    assert.deepStrictEqual(crypto.map((p) => weekdayIndex(p.date)), [2, 3, 4, 5, 6, 0, 1]);
    near(crypto[3].change, 1); // Sat 10 Oct: 105 -> 106
    const stocks = dailyPoints([lot(hold('A', 'NSE'), series(false))], { days: 7 });
    assert.deepStrictEqual(stocks.map((p) => weekdayIndex(p.date)), [2, 3, 4, 0, 1]);
  });

  it('a history that merely starts late joins at its first close with no change', () => {
    for (const buyDate of [undefined, '2026-01-02']) {
      const lots = [
        lot(hold('A', 'NSE', 1), [['2026-10-05', 100], ['2026-10-06', 100], ['2026-10-07', 100], ['2026-10-08', 100]]),
        lot(hold('B', 'NSE', 1, 10, buyDate), [['2026-10-07', 50], ['2026-10-08', 55]]),
      ];
      check(dailyPoints(lots, { days: 4 }), [
        ['2026-10-05', 100],
        ['2026-10-06', 100, 0, 0],
        ['2026-10-07', 150, 0, 0], // B is worth 40 more than it cost, but that was not made today
        ['2026-10-08', 155, 5, 3.3333333], // 5 / 150
      ]);
    }
  });

  it('a purchase in the window whose first close comes later counts against its price', () => {
    const lots = [
      lot(hold('A', 'NSE', 1), [['2026-10-05', 100], ['2026-10-06', 100], ['2026-10-07', 100]]),
      lot(hold('B', 'NSE', 2, 48, '2026-10-06'), [['2026-10-07', 50]]),
    ];
    check(dailyPoints(lots, { days: 3 }), [
      ['2026-10-05', 100],
      ['2026-10-06', 100, 0, 0],
      ['2026-10-07', 200, 4, 2.0408163], // 2 x (50 - 48); 4 / (100 + 96)
    ]);
  });

  it('the first day of the window is compared with the day before it, when there is one', () => {
    const pairs: Array<[string, number]> = [['2026-10-05', 80], ['2026-10-06', 100], ['2026-10-07', 101], ['2026-10-08', 101], ['2026-10-09', 202]];
    const lots = [lot(hold('A', 'NSE', 1), pairs)];
    check(dailyPoints(lots, { days: 3 }), [
      ['2026-10-07', 101, 1, 1],
      ['2026-10-08', 101, 0, 0],
      ['2026-10-09', 202, 101, 100],
    ]);
    check(dailyPoints(lots, { days: 2, today: '2026-10-07' }), [
      ['2026-10-06', 100, 20, 25], // 20 / 80
      ['2026-10-07', 101, 1, 1],
    ]);
  });

  it('no lots, one close, a purchase after the last close, and worthless lots', () => {
    assert.deepStrictEqual(dailyPoints([], { days: 30 }), []);
    check(dailyPoints([lot(hold('A', 'NSE', 2), [['2026-10-05', 7]])], { days: 30 }), [['2026-10-05', 14]]);
    assert.deepStrictEqual(dailyPoints([lot(hold('A', 'NSE', 1, 5, '2026-10-06'), [['2026-10-02', 7], ['2026-10-05', 7]])], { days: 30 }), []);
    const zero = dailyPoints([lot(hold('A', 'NSE', 1), [['2026-10-05', 0], ['2026-10-06', 5]])], { days: 30 });
    assert.deepStrictEqual(zero.map((p) => p.percent), [undefined, undefined], 'nothing to divide by');
  });
});

describe('deepestDip', () => {
  it('is the largest fall from a peak of the compounded series', () => {
    near(deepestDip([10, -5, -10, 20, -1]), -14.5); // 1.1 -> 1.045 -> 0.9405; 0.9405 / 1.1 = 0.855
    near(deepestDip([-2, -3]), -4.94); // 0.98 x 0.97 = 0.9506, from the starting level
    near(deepestDip([-10, 30, -5]), -10);
    near(deepestDip([5, -100]), -100);
  });

  it('is zero without a fall', () => {
    assert.strictEqual(deepestDip([]), 0);
    assert.strictEqual(deepestDip([0, 1, 2]), 0);
  });
});

it('weekdayIndex counts from Monday', () => {
  assert.deepStrictEqual(['2026-10-05', '2026-10-09', '2026-10-10', '2026-10-11'].map(weekdayIndex), [0, 4, 5, 6]);
});
