// @ts-check
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/**
 * The bundled fonts, per @fontsource package: only the weights and subsets panel.css declares (latin-ext holds the rupee
 * sign). The OFL asks for its text to travel with the fonts, so each package's licence is copied beside them.
 */
const FONTS = [
  {
    name: 'ibm-plex-mono',
    licence: 'LICENSE-IBM-Plex-Mono.txt',
    faces: ['latin-400', 'latin-ext-400', 'latin-600', 'latin-ext-600'],
  },
  {
    name: 'ibm-plex-sans-condensed',
    licence: 'LICENSE-IBM-Plex-Sans-Condensed.txt',
    faces: ['latin-500', 'latin-ext-500', 'latin-600', 'latin-ext-600', 'latin-700'],
  },
];

function copyFonts(mediaDir) {
  const out = path.join(mediaDir, 'fonts');
  fs.mkdirSync(out, { recursive: true });
  for (const font of FONTS) {
    const pkg = path.join(__dirname, 'node_modules', '@fontsource', font.name);
    for (const face of font.faces) {
      const file = `${font.name}-${face}-normal.woff2`;
      fs.copyFileSync(path.join(pkg, 'files', file), path.join(out, file));
    }
    fs.copyFileSync(path.join(pkg, 'LICENSE'), path.join(out, font.licence));
  }
}

function copyMedia() {
  const mediaDir = path.join(__dirname, 'dist', 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const chartSrc = path.join(__dirname, 'node_modules', 'chart.js', 'dist', 'chart.umd.min.js');
  fs.copyFileSync(chartSrc, path.join(mediaDir, 'chart.umd.min.js'));
  copyFonts(mediaDir);
  // Static webview assets live in ./media. Only .css/.js are copied: the icon and README screenshots in the same
  // folder are not used by the webview.
  const own = path.join(__dirname, 'media');
  if (fs.existsSync(own)) {
    for (const f of fs.readdirSync(own)) {
      if (/\.(css|js)$/.test(f)) fs.copyFileSync(path.join(own, f), path.join(mediaDir, f));
    }
  }
}

/** @type {import('esbuild').Plugin} */
const watchLogPlugin = {
  name: 'watch-log',
  setup(build) {
    build.onStart(() => console.log('[watch] build started'));
    build.onEnd((result) => {
      for (const e of result.errors) console.error(`ERROR: ${e.text}`);
      console.log('[watch] build finished');
    });
  },
};

async function main() {
  const ctx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    sourcemap: !production,
    minify: production,
    logLevel: 'info',
    plugins: watch ? [watchLogPlugin] : [],
  });
  copyMedia();
  if (watch) {
    await ctx.watch();
  } else {
    await ctx.rebuild();
    await ctx.dispose();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
