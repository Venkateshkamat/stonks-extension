import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { buildHtml, makeNonce, parseWebviewMessage, TRADINGVIEW_FRAME_SRC, TRADINGVIEW_SCRIPT_SRC } from '../../src/panel/protocol';
import { VISUALS } from '../../src/panel/visuals';

describe('parseWebviewMessage', () => {
  it('accepts ready and the simple actions', () => {
    assert.deepStrictEqual(parseWebviewMessage({ type: 'ready' }), { type: 'ready' });
    for (const action of ['add', 'refresh', 'toggleHide']) {
      assert.deepStrictEqual(parseWebviewMessage({ type: 'action', action }), { type: 'action', action });
    }
  });

  it('accepts diag and error reports from the webview, normalising their fields', () => {
    const full = {
      type: 'diag',
      chartLib: true,
      chartRendered: false,
      holdingRows: 3,
      currencyButtons: 2,
      rangeButtons: 3,
      pinButtons: 9,
      viewButtons: 3,
      view: 'heatmap',
      extendedButtons: 1,
      extendedColumns: 1,
      marketRows: 5,
      heatmapContainer: true,
      heatmapIframe: true,
      heatmapLoaded: false,
      heatmapSource: 'SPX500',
      cspViolations: ['style-src inline'],
      visuals: ['donut', 'spark'],
      importStep: 'review',
    };
    assert.deepStrictEqual(parseWebviewMessage(full), full);
    assert.deepStrictEqual(parseWebviewMessage({ type: 'diag', chartLib: 'yes' }), {
      type: 'diag',
      chartLib: false,
      chartRendered: false,
      holdingRows: 0,
      currencyButtons: 0,
      rangeButtons: 0,
      pinButtons: 0,
      viewButtons: 0,
      view: '',
      extendedButtons: 0,
      extendedColumns: 0,
      marketRows: 0,
      heatmapContainer: false,
      heatmapIframe: false,
      heatmapLoaded: false,
      heatmapSource: '',
      cspViolations: [],
      visuals: [],
      importStep: '',
    });
    const messy = parseWebviewMessage({ type: 'diag', cspViolations: ['a', 3, null, 'x'.repeat(500), ...Array(20).fill('z')] });
    assert.ok(messy?.type === 'diag' && messy.cspViolations.length === 10 && messy.cspViolations[1].length === 200, 'only strings, capped');
    assert.deepStrictEqual(parseWebviewMessage({ type: 'error', message: 'boom' }), { type: 'error', message: 'boom' });
    assert.deepStrictEqual(parseWebviewMessage({ type: 'error', message: 42 }), { type: 'error', message: 'unknown error' });
    const long = parseWebviewMessage({ type: 'error', message: 'x'.repeat(5000) });
    assert.ok(long?.type === 'error' && long.message.length === 500);
  });

  it('keeps only known, distinct visual ids of a diag report, capped', () => {
    const visuals = (raw: unknown) => {
      const m = parseWebviewMessage({ type: 'diag', visuals: raw });
      return m?.type === 'diag' ? m.visuals : undefined;
    };
    assert.deepStrictEqual(visuals(['stats', 'junk', 7, null, 'stats', 'donut']), ['stats', 'donut']);
    for (const bad of ['donut', 5, null, {}, { length: 1, 0: 'donut' }]) assert.deepStrictEqual(visuals(bad), []);
    assert.deepStrictEqual(visuals([...Array(100).fill('x'), 'donut']), [], 'only the first 100 entries are looked at');
  });

  it('setVisuals: rejects anything but an array, drops unknown ids and duplicates, caps the length', () => {
    const parse = (visuals: unknown) => parseWebviewMessage({ type: 'setVisuals', visuals, extra: 1 });
    assert.deepStrictEqual(parse(['pl', 'donut']), { type: 'setVisuals', visuals: ['pl', 'donut'] });
    assert.deepStrictEqual(parse([]), { type: 'setVisuals', visuals: [] }, 'an empty layout is valid');
    assert.deepStrictEqual(parse(['map', 'Map', 'map', '', 3, null, {}, ['pl'], '__proto__', 'spark', 'map']), { type: 'setVisuals', visuals: ['map', 'spark'] });
    for (const bad of [undefined, null, 'donut', 3, {}, { length: 1, 0: 'donut' }]) assert.strictEqual(parse(bad), undefined);
    assert.strictEqual(parseWebviewMessage({ type: 'setVisuals' }), undefined);
    assert.deepStrictEqual(parse([...Array(100).fill('x'), 'donut']), { type: 'setVisuals', visuals: [] }, 'only the first 100 entries are looked at');
    assert.deepStrictEqual(parse([...Array(99).fill('pl'), 'donut', 'map']), { type: 'setVisuals', visuals: ['pl', 'donut'] });
    const all = VISUALS.map((v) => v.id);
    assert.deepStrictEqual(parse([...all, ...all, ...all]), { type: 'setVisuals', visuals: all });
  });

  it('requires a string id for edit / remove', () => {
    assert.deepStrictEqual(parseWebviewMessage({ type: 'action', action: 'edit', id: 'abc' }), { type: 'action', action: 'edit', id: 'abc' });
    assert.deepStrictEqual(parseWebviewMessage({ type: 'action', action: 'remove', id: 'abc', extra: 1 }), { type: 'action', action: 'remove', id: 'abc' });
    assert.strictEqual(parseWebviewMessage({ type: 'action', action: 'edit' }), undefined);
    assert.strictEqual(parseWebviewMessage({ type: 'action', action: 'remove', id: 5 }), undefined);
    assert.strictEqual(parseWebviewMessage({ type: 'action', action: 'edit', id: '' }), undefined);
  });

  it('accepts the pre/after-market fetch request (and ignores any payload)', () => {
    assert.deepStrictEqual(parseWebviewMessage({ type: 'fetchExtendedHours' }), { type: 'fetchExtendedHours' });
    assert.deepStrictEqual(parseWebviewMessage({ type: 'fetchExtendedHours', symbols: ['AAPL'], force: true }), { type: 'fetchExtendedHours' });
    for (const bad of ['fetchExtendedHour', 'FetchExtendedHours', 'extendedHours', '']) assert.strictEqual(parseWebviewMessage({ type: bad }), undefined);
    assert.strictEqual(parseWebviewMessage({ type: 'action', action: 'fetchExtendedHours' }), undefined);
  });

  it('accepts only INR / USD for setCurrency', () => {
    assert.deepStrictEqual(parseWebviewMessage({ type: 'setCurrency', currency: 'USD' }), { type: 'setCurrency', currency: 'USD' });
    assert.deepStrictEqual(parseWebviewMessage({ type: 'setCurrency', currency: 'INR', x: 1 }), { type: 'setCurrency', currency: 'INR' });
    for (const bad of ['EUR', '', 5, undefined, null]) assert.strictEqual(parseWebviewMessage({ type: 'setCurrency', currency: bad }), undefined);
  });

  it('accepts only 1D / 15D / 30D for setRange', () => {
    for (const range of ['1D', '15D', '30D']) assert.deepStrictEqual(parseWebviewMessage({ type: 'setRange', range, x: 1 }), { type: 'setRange', range });
    for (const bad of ['7D', '1d', '', 30, undefined, null]) assert.strictEqual(parseWebviewMessage({ type: 'setRange', range: bad }), undefined);
  });

  it('accepts only known views for setView', () => {
    for (const view of ['stocks', 'crypto', 'heatmap']) assert.deepStrictEqual(parseWebviewMessage({ type: 'setView', view, x: 1 }), { type: 'setView', view });
    for (const bad of ['Stocks', 'bonds', '', 1, undefined, null, {}]) assert.strictEqual(parseWebviewMessage({ type: 'setView', view: bad }), undefined);
  });

  it('accepts only known heatmap sources for setHeatmapSource', () => {
    for (const source of ['SPX500', 'NASDAQ100', 'DJDJI', 'SENSEX', 'CRYPTO']) {
      assert.deepStrictEqual(parseWebviewMessage({ type: 'setHeatmapSource', source, x: 1 }), { type: 'setHeatmapSource', source });
    }
    for (const bad of ['NIFTY50', 'spx500', '', 5, undefined, null, '<script>']) assert.strictEqual(parseWebviewMessage({ type: 'setHeatmapSource', source: bad }), undefined);
  });

  it('add carries an optional stocks / crypto group and ignores anything else', () => {
    assert.deepStrictEqual(parseWebviewMessage({ type: 'action', action: 'add' }), { type: 'action', action: 'add' });
    assert.deepStrictEqual(parseWebviewMessage({ type: 'action', action: 'add', group: 'crypto' }), { type: 'action', action: 'add', group: 'crypto' });
    assert.deepStrictEqual(parseWebviewMessage({ type: 'action', action: 'add', group: 'stocks' }), { type: 'action', action: 'add', group: 'stocks' });
    assert.deepStrictEqual(parseWebviewMessage({ type: 'action', action: 'add', group: 'evil' }), { type: 'action', action: 'add' });
  });

  it('rejects anything unexpected', () => {
    for (const bad of [null, undefined, 'x', 3, [], {}, { type: 'action' }, { type: 'action', action: 'format-disk' }, { type: 'nope' }]) {
      assert.strictEqual(parseWebviewMessage(bad), undefined);
    }
  });
});

describe('buildHtml', () => {
  const html = buildHtml({
    cspSource: 'https://x.vscode-cdn.net',
    nonce: 'NONCE123',
    styleUri: 'https://x.vscode-cdn.net/panel.css',
    visualsStyleUri: 'https://x.vscode-cdn.net/visuals.css',
    importStyleUri: 'https://x.vscode-cdn.net/import.css',
    chartUri: 'https://x.vscode-cdn.net/chart.umd.min.js',
    visualsUri: 'https://x.vscode-cdn.net/visuals.js',
    importUri: 'https://x.vscode-cdn.net/import.js',
    scriptUri: 'https://x.vscode-cdn.net/panel.js',
  });

  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? '';
  const directive = (name: string) => csp.split('; ').find((d) => d.startsWith(`${name} `));

  it('sets a strict CSP: nonce for our scripts, no unsafe-inline / unsafe-eval, no wildcards', () => {
    assert.ok(csp.includes("default-src 'none'"));
    assert.ok(directive('script-src')?.includes("'nonce-NONCE123'"));
    assert.ok(!csp.includes("'unsafe-inline'") && !csp.includes("'unsafe-eval'") && !csp.includes('*'));
    assert.ok(!directive('connect-src'), 'no network access for our own code');
    assert.strictEqual(directive('style-src'), 'style-src https://x.vscode-cdn.net', 'styles stay local');
  });

  it('loads the visuals and the import screen before the panel script that uses them, and their styles after the theme', () => {
    const files = [...html.matchAll(/<(?:script nonce="NONCE123" src|link rel="stylesheet" href)="[^"]*\/([^"/]+)"/g)].map((m) => m[1]);
    assert.deepStrictEqual(files, ['panel.css', 'visuals.css', 'import.css', 'chart.umd.min.js', 'visuals.js', 'import.js', 'panel.js']);
  });

  it('opens up only what the TradingView heatmap widget needs: its loader script and its widget iframe', () => {
    assert.strictEqual(directive('script-src'), `script-src 'nonce-NONCE123' ${TRADINGVIEW_SCRIPT_SRC}`);
    assert.strictEqual(TRADINGVIEW_SCRIPT_SRC, 'https://s3.tradingview.com');
    assert.strictEqual(directive('frame-src'), `frame-src ${TRADINGVIEW_FRAME_SRC.join(' ')}`);
    assert.deepStrictEqual(TRADINGVIEW_FRAME_SRC, ['https://www.tradingview-widget.com', 'https://s.tradingview.com']);
    const origins = new Set(csp.match(/https:\/\/[a-z0-9.-]+/g));
    assert.deepStrictEqual([...origins].sort(), ['https://s.tradingview.com', 'https://s3.tradingview.com', 'https://www.tradingview-widget.com', 'https://x.vscode-cdn.net']);
    // The page itself references only the local resources.
    assert.ok(!/(src|href)="https?:\/\/(?!x\.vscode-cdn\.net)/.test(html));
  });

  it('nonces every script and has no inline script or style', () => {
    const scripts = html.match(/<script[^>]*>/g) ?? [];
    assert.strictEqual(scripts.length, 4);
    for (const s of scripts) assert.ok(s.includes('nonce="NONCE123"') && s.includes('src="'));
    assert.ok(!/<style/i.test(html));
    assert.ok(!/ style=/i.test(html));
  });
});

describe('makeNonce', () => {
  it('produces 32 alphanumeric characters that differ between calls', () => {
    const a = makeNonce();
    assert.ok(/^[A-Za-z0-9]{32}$/.test(a));
    assert.notStrictEqual(a, makeNonce());
  });
});

describe('webview assets', () => {
  const dir = path.join(__dirname, '..', '..', '..', 'media');

  it('ship panel.js and panel.css', () => {
    assert.ok(fs.existsSync(path.join(dir, 'panel.js')));
    assert.ok(fs.existsSync(path.join(dir, 'panel.css')));
  });

  it('panel.js loads the TradingView widget scripts only from the allowed script origin', () => {
    const js = fs.readFileSync(path.join(dir, 'panel.js'), 'utf8');
    const urls = js.match(/https:\/\/[a-z0-9.\-]+[^\s'"]*/g) ?? [];
    const scripts = urls.filter((u) => u.endsWith('.js'));
    assert.strictEqual(scripts.length, 2);
    for (const u of scripts) assert.ok(u.startsWith(`${TRADINGVIEW_SCRIPT_SRC}/external-embedding/embed-widget-`), u);
  });

  it('panel.js never uses innerHTML, eval or inline style attributes', () => {
    const js = fs.readFileSync(path.join(dir, 'panel.js'), 'utf8');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function|document\.write/.test(js));
    assert.ok(!/setAttribute\(\s*['"]style['"]/.test(js));
  });
});
