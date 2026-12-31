import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf8'));

describe('package manifest', () => {
  it('declares the expected identity and engine', () => {
    assert.strictEqual(pkg.name, 'stonks-watch');
    assert.strictEqual(pkg.publisher, 'venkateshkamat');
    assert.strictEqual(pkg.engines.vscode, '^1.85.0');
    assert.deepStrictEqual(pkg.activationEvents, ['onStartupFinished']);
  });

  it('has the marketplace metadata', () => {
    assert.strictEqual(pkg.version, '2.0.0');
    assert.strictEqual(pkg.displayName, 'Stonks Watch: Stocks & Crypto');
    assert.strictEqual(pkg.license, 'MIT');
    assert.strictEqual(pkg.author, 'Venkatesh Kamat');
    assert.strictEqual(pkg.repository.url, 'https://github.com/Venkateshkamat/stonks-extension.git');
    assert.ok(pkg.homepage && pkg.bugs.url);
    assert.ok(pkg.keywords.length > 5);
    assert.strictEqual(pkg.capabilities.untrustedWorkspaces.supported, true);
    assert.strictEqual(pkg.capabilities.virtualWorkspaces, true);
  });

  it('packages an explicit file allowlist that exists on disk, plus a PNG icon', () => {
    const root = path.join(__dirname, '..', '..', '..');
    assert.ok(Array.isArray(pkg.files));
    for (const f of ['media/icon.png', 'README.md', 'CHANGELOG.md', 'LICENSE', 'dist/extension.js']) assert.ok(pkg.files.includes(f), f);
    // dist/ is a build output, so only the sources of the allowlist are checked here.
    for (const f of pkg.files.filter((x: string) => !x.startsWith('dist/'))) assert.ok(fs.existsSync(path.join(root, f)), `${f} is missing`);
    assert.strictEqual(pkg.icon, 'media/icon.png');
    const png = fs.readFileSync(path.join(root, pkg.icon));
    assert.strictEqual(png.subarray(1, 4).toString('ascii'), 'PNG');
    assert.ok(png.readUInt32BE(16) >= 128 && png.readUInt32BE(20) >= 128, 'icon is at least 128x128');
    assert.ok(!fs.existsSync(path.join(root, '.vscodeignore')), 'the files allowlist replaces .vscodeignore');
  });

  it('packages exactly the scripts and stylesheets of the webview', () => {
    const root = path.join(__dirname, '..', '..', '..');
    const own = fs.readdirSync(path.join(root, 'media')).filter((f) => /\.(css|js)$/.test(f)).map((f) => `dist/media/${f}`);
    const listed = pkg.files.filter((f: string) => /^dist\/media\/[^/]+$/.test(f));
    assert.deepStrictEqual(listed.sort(), [...own, 'dist/media/chart.umd.min.js'].sort());
  });

  it('packages exactly the fonts the panel stylesheet loads, with their licences', () => {
    const root = path.join(__dirname, '..', '..', '..');
    const css = fs.readFileSync(path.join(root, 'media', 'panel.css'), 'utf8');
    const loaded = [...css.matchAll(/url\('fonts\/([^']+)'\)/g)].map((m) => `dist/media/fonts/${m[1]}`).sort();
    const listed: string[] = pkg.files.filter((f: string) => f.startsWith('dist/media/fonts/'));
    assert.ok(loaded.length > 0);
    assert.deepStrictEqual(listed.filter((f) => f.endsWith('.woff2')).sort(), loaded);
    assert.deepStrictEqual(listed.filter((f) => !f.endsWith('.woff2')).sort(), [
      'dist/media/fonts/LICENSE-IBM-Plex-Mono.txt',
      'dist/media/fonts/LICENSE-IBM-Plex-Sans-Condensed.txt',
    ]);
    // The rupee sign (U+20B9) is in the latin-ext subset, so every text weight that shows money needs it.
    for (const face of ['mono-latin-ext-400', 'mono-latin-ext-600', 'sans-condensed-latin-ext-500', 'sans-condensed-latin-ext-600']) {
      assert.ok(loaded.includes(`dist/media/fonts/ibm-plex-${face}-normal.woff2`), face);
    }
  });

  it('contributes all stonks commands under the Stonks category', () => {
    const ids = pkg.contributes.commands.map((c: { command: string }) => c.command).sort();
    assert.deepStrictEqual(ids, [
      'stonks.addHolding',
      'stonks.clearFinnhubApiKey',
      'stonks.editHolding',
      'stonks.importHoldings',
      'stonks.openPortfolio',
      'stonks.pinTicker',
      'stonks.refresh',
      'stonks.removeHolding',
      'stonks.setBaseCurrency',
      'stonks.setFinnhubApiKey',
      'stonks.setRefreshInterval',
      'stonks.setStatusBarDuration',
      'stonks.toggleHideAmounts',
      'stonks.unpinTicker',
    ]);
    for (const c of pkg.contributes.commands) assert.strictEqual(c.category, 'Stonks');
  });

  it('contributes the stonks.* settings with spec defaults', () => {
    const p = pkg.contributes.configuration.properties;
    assert.strictEqual(p['stonks.baseCurrency'].default, 'INR');
    assert.deepStrictEqual(p['stonks.baseCurrency'].enum, ['INR', 'USD']);
    assert.strictEqual(p['stonks.refreshIntervalSeconds'].default, 60);
    assert.strictEqual(p['stonks.refreshIntervalSeconds'].minimum, 15);
    assert.strictEqual(p['stonks.hideAmounts'].default, false);
    assert.strictEqual(p['stonks.statusBarDuration'].default, 'Total');
    assert.deepStrictEqual(p['stonks.statusBarDuration'].enum, ['1D', '15D', '30D', 'Total']);
    assert.strictEqual(p['stonks.statusBarDuration'].enumDescriptions.length, 4);
    assert.strictEqual(p['stonks.extendedHours'].type, 'boolean');
    assert.strictEqual(p['stonks.extendedHours'].default, false);
    assert.match(p['stonks.extendedHours'].description, /pre-market and after-hours/i);
    assert.match(p['stonks.extendedHours'].description, /button/i);
  });
});
