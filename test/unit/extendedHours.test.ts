import * as assert from 'assert';
import { fixture } from '../helpers';
import { setup } from '../controllerSetup';
import { FakeTimers } from '../fakeTimers';
import { MarketDataService } from '../../src/market/marketData';
import { YAHOO_USER_AGENT } from '../../src/market/yahoo';
import { mockFetch } from '../helpers';
import { Emitter } from '../../src/util/emitter';
import { FocusSource } from '../../src/util/focus';

const utc = (s: string): number => Date.parse(`${s}Z`);
const MIN = 60_000;
const HOUR = 60 * MIN;
const PRE_URL = 'includePrePost=true';

const calls = (fetch: { calls: string[] }, needle = PRE_URL): number => fetch.calls.filter((c) => c.includes(needle)).length;

async function withTimers<T>(clock: { t: number }, body: (timers: FakeTimers) => Promise<T>): Promise<T> {
  const timers = new FakeTimers(clock);
  timers.install();
  try {
    return await body(timers);
  } finally {
    timers.uninstall();
  }
}

class FakeFocus implements FocusSource {
  private readonly emitter = new Emitter<boolean>();
  readonly onDidChange = this.emitter.event;
  constructor(public focused: boolean) {}
}

/** Routes: the extended-hours request answers with `extended` (a body or a function), everything else with the usual fixtures. */
function routes(extended: unknown | ((url: string) => { status?: number; body?: unknown })) {
  return [
    [PRE_URL, typeof extended === 'function' ? (extended as (u: string) => { status?: number; body?: unknown }) : { body: extended }],
    ['/chart/AAPL?range=1d', { body: fixture('yahoo/AAPL.1d.json') }],
    ['/chart/RELIANCE.NS?range=1d', { body: fixture('yahoo/RELIANCE.NS.1d.json') }],
    ['USDINR%3DX', { body: fixture('yahoo/USDINR.1d.json') }],
    ['/chart/', { status: 500 }],
  ] as Parameters<typeof setup>[0] extends infer O ? (O extends { routes?: infer R } ? NonNullable<R> : never) : never;
}

const PRE_NOW = utc('2026-12-02T14:00:00'); // Wed 09:00 ET: pre-market
const PRE = fixture('yahoo/AAPL.5d5mprepost.pre.json');
const POST = fixture('yahoo/AAPL.5d5mprepost.post.json');
const WEEKEND = fixture('yahoo/AAPL.5d5mprepost.weekend.json');
const HOLIDAY = fixture('yahoo/AAPL.5d5mprepost.holiday.json');

describe('pre-market / after-hours prices in the controller', () => {
  it('fetches nothing on its own while the setting is off, even with the panel open', async () => {
    const { store, controller, fetch, clock } = setup({ now: PRE_NOW, routes: routes(PRE) });
    await withTimers(clock, async (timers) => {
      await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
      await controller.start();
      controller.setExtendedHoursWatch(true);
      await timers.advance(10 * MIN);
      assert.strictEqual(calls(fetch), 0);
      assert.strictEqual(controller.snapshot.extendedHours.enabled, false);
      assert.strictEqual(controller.snapshot.extendedHours.fetchedAt, undefined);
      assert.strictEqual(controller.snapshot.holdings[0].extended, undefined);
      assert.strictEqual(controller.extendedHoursWatching, false);
    });
    controller.dispose();
  });

  it('the button fetches the US holdings once, whatever the setting, and shows a loading state meanwhile', async () => {
    const { store, controller, fetch, clock } = setup({ now: PRE_NOW, routes: routes(PRE) });
    await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
    await store.add({ symbol: 'RELIANCE', market: 'NSE', quantity: 1, buyPrice: 1000 });
    await controller.refresh();
    const before = JSON.stringify(controller.snapshot.totals);
    const fetching: boolean[] = [];
    controller.onDidUpdate((s) => fetching.push(s.extendedHours.fetching));

    await controller.fetchExtendedHours();

    assert.strictEqual(calls(fetch), 1, 'one request, for the US holding only');
    assert.ok(fetch.calls.find((c) => c.includes(PRE_URL))!.includes('/chart/AAPL?range=5d&interval=5m'));
    assert.ok(fetch.headers[fetch.calls.findIndex((c) => c.includes(PRE_URL))]['User-Agent'] === YAHOO_USER_AGENT);
    assert.deepStrictEqual(fetching, [true, false], 'loading, then done');
    const s = controller.snapshot;
    assert.strictEqual(s.extendedHours.fetching, false);
    assert.strictEqual(s.extendedHours.fetchedAt, clock.t);
    assert.strictEqual(s.extendedHours.phase, 'pre');
    const aapl = s.holdings[0].extended!;
    assert.strictEqual(aapl.session, 'pre');
    assert.strictEqual(aapl.price, 352.35);
    assert.strictEqual(s.holdings[1].extended, undefined, 'NSE holdings have none');
    assert.strictEqual(JSON.stringify(s.totals), before, 'totals, P/L and day change are not touched');
    assert.strictEqual(s.holdings[0].pnl?.ltp, 347.725, 'the LTP stays the regular price');
    controller.dispose();
  });

  it('does nothing for a portfolio without US holdings', async () => {
    const { store, controller, fetch } = setup({ now: PRE_NOW, routes: routes(PRE) });
    await store.add({ symbol: 'RELIANCE', market: 'NSE', quantity: 1, buyPrice: 1000 });
    await store.add({ symbol: 'BTC', market: 'CRYPTO', quantity: 1, buyPrice: 1 });
    await controller.fetchExtendedHours();
    assert.strictEqual(calls(fetch), 0);
    assert.strictEqual(controller.snapshot.extendedHours.fetchedAt, undefined);
    controller.dispose();
  });

  it('fetches a symbol held in several lots once', async () => {
    const { store, controller, fetch } = setup({ now: PRE_NOW, routes: routes(PRE) });
    await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
    await store.add({ symbol: 'AAPL', market: 'US', quantity: 2, buyPrice: 120 });
    await controller.fetchExtendedHours();
    assert.strictEqual(calls(fetch), 1);
    assert.ok(controller.snapshot.holdings.every((r) => r.extended?.price === 352.35));
    controller.dispose();
  });

  it('with the setting on, fetches each cycle only while the panel is open', async () => {
    const { store, controller, fetch, clock } = setup({ now: PRE_NOW, routes: routes(PRE), settings: { extendedHours: true } });
    await withTimers(clock, async (timers) => {
      await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
      await controller.start();
      await timers.advance(5 * MIN);
      assert.strictEqual(calls(fetch), 0, 'panel closed: nothing');

      controller.setExtendedHoursWatch(true); // the panel opens on the Stocks view
      await timers.flush();
      assert.strictEqual(calls(fetch), 1, 'fetched at once');
      assert.strictEqual(controller.snapshot.holdings[0].extended?.price, 352.35);
      await timers.advance(5 * MIN);
      const open = calls(fetch);
      assert.ok(open >= 5 && open <= 7, `about once a refresh interval, got ${open}`);

      controller.setExtendedHoursWatch(false); // closed, hidden, or switched to the Crypto view
      await timers.advance(10 * MIN);
      assert.strictEqual(calls(fetch), open, 'panel closed: no more requests');
    });
    controller.dispose();
  });

  it('fetches right away when the setting is turned on while the panel is open, and stops when it is turned off', async () => {
    const { store, controller, fetch, clock, settings } = setup({ now: PRE_NOW, routes: routes(PRE) });
    await withTimers(clock, async (timers) => {
      await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
      await controller.start();
      controller.setExtendedHoursWatch(true);
      await timers.advance(3 * MIN);
      assert.strictEqual(calls(fetch), 0);
      settings.value = { ...settings.value, extendedHours: true };
      controller.notifySettingsChanged();
      await timers.flush();
      assert.strictEqual(calls(fetch), 1);
      assert.strictEqual(controller.snapshot.extendedHours.enabled, true);
      settings.value = { ...settings.value, extendedHours: false };
      controller.notifySettingsChanged();
      await timers.advance(10 * MIN);
      assert.strictEqual(calls(fetch), 1);
      assert.strictEqual(controller.snapshot.extendedHours.enabled, false);
    });
    controller.dispose();
  });

  it('follows the focus slow-down, like quotes', async () => {
    const { store, controller, fetch, clock } = setup({ now: PRE_NOW, routes: routes(PRE), settings: { extendedHours: true }, deps: { focus: new FakeFocus(false) } });
    await withTimers(clock, async (timers) => {
      await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
      await controller.start();
      controller.setExtendedHoursWatch(true);
      await timers.advance(11 * MIN);
      const n = calls(fetch);
      assert.ok(n >= 3 && n <= 4, `every 5 minutes while unfocused, got ${n}`);
    });
    controller.dispose();
  });

  it('stops at the open, hides the stale reading, and picks up again after the close until 20:00 ET', async () => {
    const { store, controller, fetch, clock } = setup({ now: utc('2026-12-02T14:20:00'), routes: routes(PRE), settings: { extendedHours: true } });
    await withTimers(clock, async (timers) => {
      await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
      await controller.start();
      controller.setExtendedHoursWatch(true);
      await timers.flush();
      assert.ok(controller.snapshot.holdings[0].extended, 'pre-market reading');

      await timers.advance(10 * MIN + 30_000); // 14:30:30Z, just after the open
      const atOpen = calls(fetch);
      assert.strictEqual(controller.snapshot.extendedHours.phase, 'regular');
      assert.strictEqual(controller.snapshot.holdings[0].extended, undefined, 'a pre-market price is not shown once the regular session is on');
      await timers.advance(5 * HOUR);
      assert.strictEqual(calls(fetch), atOpen, 'no extended-hours requests during the regular session');

      await timers.advance(2 * HOUR); // 21:30:30Z, half an hour after the close
      assert.ok(calls(fetch) > atOpen, 'after-hours requests start after the close');
      assert.strictEqual(controller.snapshot.extendedHours.phase, 'post');
    });
    controller.dispose();
  });

  it('fetches every interval through the evening, then stops for good once the 20:00 ET price is in', async () => {
    const { store, controller, fetch, clock } = setup({ now: utc('2026-11-30T22:00:00'), routes: routes(POST), settings: { extendedHours: true } });
    await withTimers(clock, async (timers) => {
      await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
      await controller.start();
      controller.setExtendedHoursWatch(true);
      await timers.flush();
      const first = controller.snapshot.holdings[0].extended!;
      assert.strictEqual(first.session, 'post');
      assert.strictEqual(first.price, 354);
      assert.strictEqual(first.sessionDate, '2026-11-30');

      await timers.advance(2 * HOUR); // 17:00 ET -> 19:00 ET
      const evening = calls(fetch);
      assert.ok(evening >= 100 && evening <= 125, `about one a minute, got ${evening}`);

      await timers.advance(2 * HOUR); // past 20:00 ET (01:00Z)
      const settled = calls(fetch);
      await timers.advance(3 * HOUR);
      assert.strictEqual(calls(fetch), settled, 'the final after-hours price is in: no more requests overnight');
      assert.strictEqual(controller.snapshot.holdings[0].extended?.price, 354, 'and it stays on screen');
    });
    controller.dispose();
  });

  it('over the weekend fetches once, keeps Friday\'s price, and drops it when Monday\'s pre-market starts', async () => {
    const { store, controller, fetch, clock } = setup({ now: utc('2026-11-28T15:00:00'), routes: routes(WEEKEND), settings: { extendedHours: true } });
    await withTimers(clock, async (timers) => {
      await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
      await controller.start();
      controller.setExtendedHoursWatch(true);
      await timers.flush();
      assert.strictEqual(calls(fetch), 1);
      const q = controller.snapshot.holdings[0].extended!;
      assert.deepStrictEqual([q.session, q.sessionDate, q.price, q.reference], ['post', '2026-11-27', 359.2894, 358.70001220703125]);

      await timers.advance(40 * HOUR); // Sunday night
      assert.strictEqual(calls(fetch), 1, 'nothing changes over the weekend, so nothing is fetched');
      assert.strictEqual(controller.snapshot.holdings[0].extended?.price, 359.2894);

      await timers.advance(2 * HOUR); // Monday 05:00 ET: pre-market started at 04:00 with no trade in the fixture
      assert.ok(calls(fetch) >= 2, 'looked again when the new session started');
      assert.strictEqual(controller.snapshot.holdings[0].extended, undefined);
      assert.strictEqual(controller.snapshot.extendedHours.phase, 'pre');
    });
    controller.dispose();
  });

  it('after a holiday shows the last session that exists (Wednesday\'s after hours at 03:00 ET on the Friday after Thanksgiving)', async () => {
    const { store, controller, fetch, clock } = setup({ now: utc('2026-11-27T08:00:00'), routes: routes(HOLIDAY), settings: { extendedHours: true } });
    await withTimers(clock, async (timers) => {
      await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
      await controller.start();
      controller.setExtendedHoursWatch(true);
      await timers.flush();
      assert.strictEqual(calls(fetch), 1);
      const q = controller.snapshot.holdings[0].extended!;
      assert.deepStrictEqual([q.session, q.sessionDate, q.price], ['post', '2026-11-25', 355]);
      await timers.advance(50 * MIN); // 03:50 ET
      assert.strictEqual(calls(fetch), 1, 'settled: the night before the next pre-market costs no more requests');
    });
    controller.dispose();
  });

  it('a manual refresh also refreshes the prices while they are kept up to date, except during the regular session', async () => {
    const { store, controller, fetch, clock } = setup({ now: PRE_NOW, routes: routes(PRE), settings: { extendedHours: true } });
    await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
    controller.setExtendedHoursWatch(true);
    await new FakeTimers(clock).flush();
    assert.strictEqual(calls(fetch), 1);
    await controller.refresh('manual');
    await new FakeTimers(clock).flush();
    assert.strictEqual(calls(fetch), 2, 'forced, although it is not due yet');
    clock.t = utc('2026-12-02T16:00:00'); // regular session
    await controller.refresh('manual');
    await new FakeTimers(clock).flush();
    assert.strictEqual(calls(fetch), 2, 'nothing to fetch during the regular session');
    controller.dispose();
  });

  it('keeps the last reading and reports the error when a fetch fails', async () => {
    let fail = false;
    const { store, controller } = setup({ now: PRE_NOW, routes: routes(() => (fail ? { status: 500 } : { body: PRE })) });
    await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
    await controller.fetchExtendedHours();
    fail = true;
    await controller.fetchExtendedHours();
    const s = controller.snapshot;
    assert.strictEqual(s.holdings[0].extended?.price, 352.35);
    assert.strictEqual(s.extendedHours.errors.length, 1);
    assert.match(s.extendedHours.errors[0], /^AAPL: HTTP 500/);
    assert.strictEqual(s.extendedHours.fetching, false);
    fail = false;
    await controller.fetchExtendedHours();
    assert.deepStrictEqual(controller.snapshot.extendedHours.errors, []);
    controller.dispose();
  });

  it('backs off after an HTTP 429 instead of hammering Yahoo', async () => {
    let status = 429;
    const { store, controller, fetch, clock } = setup({ now: PRE_NOW, routes: routes(() => (status === 429 ? { status } : { body: PRE })), settings: { extendedHours: true } });
    await withTimers(clock, async (timers) => {
      await store.add({ symbol: 'AAPL', market: 'US', quantity: 1, buyPrice: 100 });
      controller.setExtendedHoursWatch(true);
      await timers.flush();
      assert.strictEqual(calls(fetch), 1);
      status = 200;
      await timers.advance(20 * MIN);
      // The shared rate limiter blocks the host for 30s+ and the next attempts come one interval apart at most.
      assert.ok(calls(fetch) <= 21, `got ${calls(fetch)}`);
      assert.ok(controller.snapshot.holdings[0].extended, 'recovers once the back-off has passed');
    });
    controller.dispose();
  });
});

describe('MarketDataService.getExtendedQuote', () => {
  const svc = (now: number) => {
    const f = mockFetch([[PRE_URL, { body: PRE }]]);
    return { f, s: new MarketDataService({ fetch: f, getFinnhubKey: () => 'key', now: () => now }) };
  };

  it('asks Yahoo for 5-minute bars including pre/post data, even with a Finnhub key, and reads them at the service clock', async () => {
    const { f, s } = svc(PRE_NOW);
    const q = await s.getExtendedQuote({ symbol: 'AAPL', market: 'US' });
    assert.deepStrictEqual(f.calls, ['https://query1.finance.yahoo.com/v8/finance/chart/AAPL?range=5d&interval=5m&includePrePost=true']);
    assert.strictEqual(f.headers[0]['User-Agent'], YAHOO_USER_AGENT);
    assert.strictEqual(q?.session, 'pre');
    assert.strictEqual(q?.price, 352.35);
  });

  it('returns undefined without a request for non-US symbols, and shares a request between concurrent calls', async () => {
    const { f, s } = svc(PRE_NOW);
    for (const market of ['NSE', 'BSE', 'CRYPTO'] as const) assert.strictEqual(await s.getExtendedQuote({ symbol: 'X', market }), undefined);
    assert.strictEqual(f.calls.length, 0);
    await Promise.all([s.getExtendedQuote({ symbol: 'AAPL', market: 'US' }), s.getExtendedQuote({ symbol: 'aapl', market: 'US' })]);
    assert.strictEqual(f.calls.length, 1);
    await s.getExtendedQuote({ symbol: 'AAPL', market: 'US' });
    assert.strictEqual(f.calls.length, 1, 'cached within the quote TTL');
    await s.getExtendedQuote({ symbol: 'AAPL', market: 'US' }, { fresh: true });
    assert.strictEqual(f.calls.length, 2);
    s.clearQuoteCache();
    await s.getExtendedQuote({ symbol: 'AAPL', market: 'US' });
    assert.strictEqual(f.calls.length, 3);
  });
});
