import * as assert from 'assert';
import { fixture } from '../helpers';
import { dateOfDay, easternDate, extendedTimingAt, formatEtTime, standardWindows, weekdayOfDate } from '../../src/market/extended';
import { NotFoundError } from '../../src/market/http';
import { parseYahooExtended } from '../../src/market/yahoo';

/**
 * The AAPL fixtures are real 5-day, 5-minute `includePrePost=true` responses (Yahoo, captured 2026-12-02 13:35 ET: the
 * sessions Wed 11-25, Fri 11-27 (an early close at 13:00 ET after Thanksgiving), Mon 11-30, Tue 12-01 and today).
 * `AAPL.5d5mprepost.json` is the capture as received, mid-session. The others are cut from it as Yahoo would have
 * answered at another moment: only the sessions that had started, bars up to then, and regularMarketPrice / Time of
 * that moment (chartPreviousClose stays the real 5-day-range one, 354.07, so a parser that used it would be caught).
 * Times below are UTC; New York is UTC-5 in winter (EST) and UTC-4 in summer.
 */
const utc = (s: string): number => Date.parse(`${s}Z`);
const live = fixture('yahoo/AAPL.5d5mprepost.json'); // Wed 2026-12-02, mid-session
const pre = fixture('yahoo/AAPL.5d5mprepost.pre.json'); // Wed 2026-12-02 09:20 ET; regularMarketPrice is Tuesday's close
const post = fixture('yahoo/AAPL.5d5mprepost.post.json'); // Mon 2026-11-30 19:00 ET; sessions up to Monday
const weekend = fixture('yahoo/AAPL.5d5mprepost.weekend.json'); // Sat 2026-11-28; sessions up to Fri 11-27 (early close); currentTradingPeriod already points at Monday
const holiday = fixture('yahoo/AAPL.5d5mprepost.holiday.json'); // Fri 2026-11-27 03:00 ET; Thursday was Thanksgiving, so the last session is Wed 11-25

const TUE_CLOSE = 351.2099914550781;
const MON_CLOSE = 352.3858947753906;
const FRI_CLOSE = 358.70001220703125;
const WED_CLOSE = 355.44500732421875;
const RANGE_START_CLOSE = 354.07; // chartPreviousClose of the 5-day range: not a previous close

describe('extendedTimingAt (which US session is relevant)', () => {
  const at = (s: string) => extendedTimingAt(utc(s));

  it('is pre-market from 04:00 ET, regular from 09:30 and after hours from 16:00 on a weekday', () => {
    assert.strictEqual(at('2026-12-02T08:59:59').phase, 'post', 'before 04:00 ET it is still last evening');
    assert.strictEqual(at('2026-12-02T08:59:59').date, '2026-12-01');
    assert.strictEqual(at('2026-12-02T09:00:00').phase, 'pre');
    assert.strictEqual(at('2026-12-02T14:29:59').phase, 'pre');
    assert.strictEqual(at('2026-12-02T14:30:00').phase, 'regular');
    assert.strictEqual(at('2026-12-02T20:59:59').phase, 'regular');
    assert.strictEqual(at('2026-12-02T21:00:00').phase, 'post');
    assert.strictEqual(at('2026-12-02T21:00:00').date, '2026-12-02');
    assert.strictEqual(at('2026-12-03T00:59:59').date, '2026-12-02', 'still the 2nd until the next pre-market');
    assert.strictEqual(at('2026-12-03T01:30:00').phase, 'post', 'after 20:00 ET it stays the last after-hours session through the night');
    assert.strictEqual(at('2026-12-03T01:30:00').date, '2026-12-02');
  });

  it('shows the last weekday session after hours at night and over the weekend', () => {
    const night = at('2026-12-01T07:00:00'); // Tue 02:00 ET
    assert.deepStrictEqual([night.phase, night.date], ['post', '2026-11-30']);
    for (const t of ['2026-11-28T15:00:00', '2026-11-29T15:00:00', '2026-11-30T08:00:00']) {
      // Saturday, Sunday and Monday 03:00 ET
      const w = at(t);
      assert.deepStrictEqual([w.phase, w.date], ['post', '2026-11-27'], t);
    }
    assert.strictEqual(at('2026-11-30T09:00:00').phase, 'pre', 'Monday 04:00 ET starts the new session');
  });

  it('follows daylight saving time', () => {
    assert.strictEqual(at('2026-07-15T07:59:59').phase, 'post'); // 03:59 EDT
    assert.strictEqual(at('2026-07-15T08:00:00').phase, 'pre'); // 04:00 EDT
    assert.strictEqual(at('2026-07-15T13:29:59').phase, 'pre');
    assert.strictEqual(at('2026-07-15T13:30:00').phase, 'regular'); // 09:30 EDT
    assert.strictEqual(at('2026-07-15T20:00:00').phase, 'post'); // 16:00 EDT
    const w = standardWindows(Math.floor(utc('2026-03-09T12:00:00') / 86_400_000)); // Monday after the change
    assert.strictEqual(w.pre.start, utc('2026-03-09T08:00:00'));
    assert.strictEqual(w.post.end, utc('2026-03-10T00:00:00'));
  });

  it('formats Eastern times and dates', () => {
    assert.strictEqual(formatEtTime(utc('2026-12-02T22:42:00')), '17:42 ET');
    assert.strictEqual(formatEtTime(utc('2026-07-15T13:05:00')), '09:05 ET');
    assert.strictEqual(easternDate(utc('2026-12-03T03:00:00')), '2026-12-02');
    assert.strictEqual(weekdayOfDate('2026-11-27'), 'Fri');
    assert.strictEqual(dateOfDay(Math.floor(utc('2026-12-02T12:00:00') / 86_400_000)), '2026-12-02');
  });
});

describe('parseYahooExtended', () => {
  const parse = (json: unknown, now: string) => parseYahooExtended(json, 'AAPL', utc(now));

  it('has nothing to show during the regular session', () => {
    assert.strictEqual(parse(live, '2026-12-02T18:20:00'), undefined);
    assert.strictEqual(parse(live, '2026-12-02T14:30:00'), undefined, 'at the open');
    assert.strictEqual(parse(live, '2026-12-02T20:59:59'), undefined, 'a second before the close');
  });

  it('reads the pre-market price from the last pre-market bar and compares it with the previous close', () => {
    const q = parse(pre, '2026-12-02T14:20:00')!; // 09:20 ET
    assert.ok(q);
    assert.strictEqual(q.session, 'pre');
    assert.strictEqual(q.sessionDate, '2026-12-02');
    assert.strictEqual(q.price, 352.35);
    assert.strictEqual(q.time, utc('2026-12-02T14:20:00'));
    assert.strictEqual(q.reference, TUE_CLOSE, "Tuesday's close (regularMarketPrice before the open)");
    assert.notStrictEqual(q.reference, RANGE_START_CLOSE, 'chartPreviousClose is the close before the 5-day range, not the previous close');
    assert.ok(Math.abs(q.change - (352.35 - TUE_CLOSE)) < 1e-9);
    assert.ok(Math.abs(q.changePercent - ((352.35 - TUE_CLOSE) / TUE_CLOSE) * 100) < 1e-9);
    assert.strictEqual(q.currency, 'USD');
    assert.strictEqual(q.symbol, 'AAPL');
  });

  it('takes the previous session\'s last regular bar as the pre-market reference when regularMarketPrice is already today\'s', () => {
    const q = parse(live, '2026-12-02T14:20:00')!; // the mid-session capture read as if it were 09:20 ET
    assert.strictEqual(q.session, 'pre');
    assert.strictEqual(q.reference, TUE_CLOSE);
    assert.ok(q.time >= utc('2026-12-02T09:00:00') && q.time < utc('2026-12-02T14:30:00'), 'a pre-market bar, never one from the regular session');
  });

  it('reads the after-hours price against the regular close in the evening', () => {
    const q = parse(post, '2026-12-01T00:00:00')!; // Mon 19:00 ET
    assert.strictEqual(q.session, 'post');
    assert.strictEqual(q.sessionDate, '2026-11-30');
    assert.strictEqual(q.price, 354);
    assert.strictEqual(q.time, utc('2026-11-30T23:55:00'));
    assert.strictEqual(q.reference, MON_CLOSE);
    assert.ok(Math.abs(q.changePercent - ((354 - MON_CLOSE) / MON_CLOSE) * 100) < 1e-9);
    assert.ok(q.changePercent > 0.4 && q.changePercent < 0.5);
  });

  it('keeps showing the last after-hours price overnight, labelled with that session\'s date', () => {
    const q = parse(post, '2026-12-01T07:00:00')!; // Tue 02:00 ET, before pre-market opens
    assert.strictEqual(q.session, 'post');
    assert.strictEqual(q.sessionDate, '2026-11-30');
    assert.strictEqual(q.price, 354);
    assert.strictEqual(q.reference, MON_CLOSE);
  });

  it('picks the session by the time from one 5-day response, each with its own windows and close', () => {
    const tue = parse(live, '2026-12-01T22:00:00')!; // Tue 17:00 ET
    assert.deepStrictEqual([tue.session, tue.sessionDate, tue.price, tue.reference], ['post', '2026-12-01', 352.17, TUE_CLOSE]);
    const overnight = parse(live, '2026-12-01T07:00:00')!; // Tue 02:00 ET: Monday's session
    assert.deepStrictEqual([overnight.session, overnight.sessionDate, overnight.price, overnight.reference], ['post', '2026-11-30', 354, MON_CLOSE]);
    const monPre = parse(live, '2026-11-30T13:00:00')!; // Mon 08:00 ET: pre-market, the previous session is the early-close Friday
    assert.deepStrictEqual([monPre.session, monPre.sessionDate, monPre.reference], ['pre', '2026-11-30', FRI_CLOSE]);
  });

  it('has nothing in the pre-market before the first trade of the session', () => {
    const j = clone(pre);
    const r = j.chart.result[0];
    r.timestamp.forEach((t: number, i: number) => {
      if (t * 1000 >= utc('2026-12-02T09:00:00')) r.indicators.quote[0].close[i] = null;
    });
    assert.strictEqual(parseYahooExtended(j, 'AAPL', utc('2026-12-02T09:03:00')), undefined);
  });

  it('shows Friday\'s after-hours price all weekend and on Monday before 04:00 ET, using Yahoo\'s early-close windows', () => {
    for (const now of ['2026-11-28T15:00:00', '2026-11-29T15:00:00', '2026-11-30T08:00:00']) {
      const q = parse(weekend, now)!;
      assert.ok(q, now);
      assert.strictEqual(q.session, 'post');
      assert.strictEqual(q.sessionDate, '2026-11-27');
      assert.strictEqual(q.price, 359.2894);
      assert.strictEqual(q.reference, FRI_CLOSE, now);
      assert.ok(Math.abs(q.changePercent - ((359.2894 - FRI_CLOSE) / FRI_CLOSE) * 100) < 1e-9);
    }
  });

  it('uses Yahoo\'s trading periods, so after hours start at 13:00 ET on an early-close day', () => {
    const q = parse(weekend, '2026-11-27T18:30:00')!; // Fri 13:30 ET: standard hours would say the regular session is on
    assert.ok(q);
    assert.strictEqual(q.session, 'post');
    assert.strictEqual(q.reference, FRI_CLOSE);
    assert.strictEqual(parseYahooExtended(stripPeriods(weekend), 'AAPL', utc('2026-11-27T18:30:00')), undefined, 'without them it is the regular session');
  });

  it('falls back to the last session that exists on a holiday: Friday 03:00 ET after Thanksgiving shows Wednesday\'s after hours', () => {
    for (const [name, json] of [['the response of that moment', holiday], ['the later full capture', live]] as const) {
      const q = parse(json, '2026-11-27T08:00:00')!; // Fri 03:00 ET
      assert.ok(q, name);
      assert.strictEqual(q.session, 'post', name);
      assert.strictEqual(q.sessionDate, '2026-11-25', name);
      assert.strictEqual(q.price, 355, name);
      assert.strictEqual(q.time, utc('2026-11-25T23:55:00'), name);
      assert.strictEqual(q.reference, WED_CLOSE, name);
    }
    const thanksgiving = parse(holiday, '2026-11-26T17:00:00')!; // Thu 12:00 ET: no session today
    assert.deepStrictEqual([thanksgiving.session, thanksgiving.sessionDate, thanksgiving.price], ['post', '2026-11-25', 355]);
    const thursdayNight = parse(holiday, '2026-11-27T02:00:00')!;
    assert.strictEqual(thursdayNight.sessionDate, '2026-11-25');
  });

  it('works without reported windows by assuming standard hours and the previous weekday', () => {
    const q = parseYahooExtended(stripPeriods(post), 'AAPL', utc('2026-12-01T00:00:00'))!;
    assert.deepStrictEqual([q.session, q.sessionDate, q.price, q.reference], ['post', '2026-11-30', 354, MON_CLOSE]);
    assert.strictEqual(parseYahooExtended(stripPeriods(post), 'AAPL', utc('2026-11-30T18:00:00')), undefined, 'regular session');
  });

  it('skips null bars at the end of the window and bars outside it', () => {
    const j = clone(post);
    const r = j.chart.result[0];
    const closes = r.indicators.quote[0].close as Array<number | null>;
    const n = closes.length;
    closes[n - 1] = null;
    closes[n - 2] = null;
    const q = parseYahooExtended(j, 'AAPL', utc('2026-12-01T07:00:00'))!;
    assert.strictEqual(q.time, r.timestamp[n - 3] * 1000);
    assert.strictEqual(q.price, closes[n - 3]);
  });

  it('has nothing when the window has no priced bar', () => {
    const j = clone(post);
    const r = j.chart.result[0];
    const ts = r.timestamp as number[];
    const closes = r.indicators.quote[0].close as Array<number | null>;
    ts.forEach((t, i) => {
      if (t * 1000 >= utc('2026-11-30T21:00:00')) closes[i] = null;
    });
    assert.strictEqual(parseYahooExtended(j, 'AAPL', utc('2026-12-01T07:00:00')), undefined);
  });

  it('falls back to the session\'s last regular bar when regularMarketTime does not belong to it', () => {
    const j = clone(post);
    j.chart.result[0].meta.regularMarketTime = utc('2026-11-30T23:00:00') / 1000; // an after-hours time: regularMarketPrice may not be the close
    j.chart.result[0].meta.regularMarketPrice = 999;
    const q = parseYahooExtended(j, 'AAPL', utc('2026-12-01T07:00:00'))!;
    assert.strictEqual(q.reference, MON_CLOSE, "the fixture's close is its last regular bar");
  });

  it('has nothing for symbols without extended trading data (NSE, BSE, crypto)', () => {
    for (const f of ['yahoo/RELIANCE.NS.1d.json', 'yahoo/BTC-USD.1d.json']) {
      for (const now of ['2026-12-02T14:00:00', '2026-12-03T02:00:00', '2026-11-28T15:00:00']) assert.strictEqual(parseYahooExtended(fixture(f), 'X', utc(now)), undefined, `${f} ${now}`);
    }
  });

  it('rejects unusable responses', () => {
    assert.throws(() => parseYahooExtended(fixture('yahoo/notfound.json'), 'NOPE', utc('2026-12-02T14:00:00')), NotFoundError);
    assert.strictEqual(parseYahooExtended({ chart: { result: [{ meta: { hasPrePostMarketData: true } }] } }, 'AAPL', utc('2026-12-02T14:00:00')), undefined);
  });
});

function clone<T>(v: T): any {
  return JSON.parse(JSON.stringify(v));
}

function stripPeriods(json: unknown): unknown {
  const j = clone(json);
  delete j.chart.result[0].meta.tradingPeriods;
  delete j.chart.result[0].meta.currentTradingPeriod;
  return j;
}
