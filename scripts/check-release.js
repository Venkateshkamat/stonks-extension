// Release checks used by .github/workflows/publish.yml (and runnable locally):
//
//   node scripts/check-release.js version <tag>      the tag (a leading "v" is ignored) must equal package.json's version
//   node scripts/check-release.js vsix <file.vsix>   the .vsix must contain only the files an extension needs at runtime
//
// Exits with a non-zero code and a "::error::" message (a GitHub Actions annotation) when a check fails.
// It has no dependencies; the zip directory is read with Node's own fs.
'use strict';
const fs = require('fs');
const path = require('path');

/** "v1.2.3" -> "1.2.3". */
function normalizeTag(tag) {
  return String(tag ?? '').trim().replace(/^v/, '');
}

/** Compares a release tag with the version in package.json. Returns { ok, version, message }. */
function checkVersion(tag, packageVersion) {
  const wanted = normalizeTag(tag);
  if (!wanted) {
    return { ok: false, version: packageVersion, message: 'No release tag was given.' };
  }
  if (wanted !== packageVersion) {
    return {
      ok: false,
      version: packageVersion,
      message: `The release tag "${tag}" (version ${wanted}) does not match the version in package.json (${packageVersion}). Bump the version, push, and create the release from a tag that matches.`
    };
  }
  return { ok: true, version: packageVersion, message: `Tag ${tag} matches package.json version ${packageVersion}.` };
}

/** What may be inside the .vsix: the generated files, the standard docs and the runtime files (case-insensitive). */
const ALLOWED_VSIX_ENTRIES = [
  /^\[Content_Types\]\.xml$/,
  /^extension\.vsixmanifest$/,
  /^extension\/package\.json$/,
  /^extension\/(readme|changelog)\.md$/i,
  /^extension\/licen[sc]e(\.txt|\.md)?$/i,
  /^extension\/media\/icon\.png$/,
  /^extension\/dist\/extension\.js$/,
  /^extension\/dist\/media\/(chart\.umd\.min\.js|(panel|visuals|import)\.(css|js))$/,
  /^extension\/dist\/media\/fonts\/ibm-plex-mono-(latin|latin-ext)-(400|600)-normal\.woff2$/,
  /^extension\/dist\/media\/fonts\/ibm-plex-sans-condensed-((latin|latin-ext)-(500|600)|latin-700)-normal\.woff2$/,
  /^extension\/dist\/media\/fonts\/LICENSE-IBM-Plex-(Mono|Sans-Condensed)\.txt$/
];

/** Names that are rejected even if a pattern above were ever widened: sources, tests, tooling, secrets, source maps. */
const FORBIDDEN_NAMES =
  /(^|\/)(src|test|dev|scripts|out|node_modules|\.vscode|\.vscode-test|\.claude|\.github)\/|(^|\/)(CLAUDE\.md|\.env[^/]*|\.gitignore|tsconfig\.json|esbuild\.js)$|\.(pem|key|map|ts)$/i;

/** The bundled webview fonts and their licences (copied by esbuild.js). */
const FONT_ENTRIES = [
  'ibm-plex-mono-latin-400-normal.woff2',
  'ibm-plex-mono-latin-ext-400-normal.woff2',
  'ibm-plex-mono-latin-600-normal.woff2',
  'ibm-plex-mono-latin-ext-600-normal.woff2',
  'ibm-plex-sans-condensed-latin-500-normal.woff2',
  'ibm-plex-sans-condensed-latin-ext-500-normal.woff2',
  'ibm-plex-sans-condensed-latin-600-normal.woff2',
  'ibm-plex-sans-condensed-latin-ext-600-normal.woff2',
  'ibm-plex-sans-condensed-latin-700-normal.woff2',
  'LICENSE-IBM-Plex-Mono.txt',
  'LICENSE-IBM-Plex-Sans-Condensed.txt'
].map((f) => `extension/dist/media/fonts/${f}`);

/** Files the extension cannot work without, and the docs the stores show. */
const REQUIRED_VSIX_ENTRIES = [
  'extension/package.json',
  'extension/dist/extension.js',
  'extension/dist/media/chart.umd.min.js',
  'extension/dist/media/panel.css',
  'extension/dist/media/panel.js',
  'extension/dist/media/visuals.css',
  'extension/dist/media/visuals.js',
  'extension/dist/media/import.css',
  'extension/dist/media/import.js',
  ...FONT_ENTRIES,
  'extension/media/icon.png'
];
const REQUIRED_DOCS = [
  { name: 'README.md', re: /^extension\/readme\.md$/i },
  { name: 'CHANGELOG.md', re: /^extension\/changelog\.md$/i },
  { name: 'LICENSE', re: /^extension\/licen[sc]e(\.txt|\.md)?$/i }
];

/** Checks the list of file names in a .vsix. Returns { ok, unexpected, missing }. */
function checkVsixEntries(entries) {
  const names = entries.filter((n) => !n.endsWith('/'));
  const unexpected = names.filter((n) => FORBIDDEN_NAMES.test(n) || !ALLOWED_VSIX_ENTRIES.some((re) => re.test(n)));
  const missing = [
    ...REQUIRED_VSIX_ENTRIES.filter((n) => !names.includes(n)),
    ...REQUIRED_DOCS.filter((d) => !names.some((n) => d.re.test(n))).map((d) => d.name)
  ];
  return { ok: unexpected.length === 0 && missing.length === 0, unexpected, missing };
}

/** The file names of a zip (.vsix), read from its central directory. */
function listZipEntries(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(`${file} is not a zip file`);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`${file}: broken zip directory`);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    names.push(buf.toString('utf8', p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

function fail(message) {
  console.error(`::error::${message}`);
  process.exitCode = 1;
}

function main(argv) {
  const [mode, arg] = argv;
  if (mode === 'version') {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
    const r = checkVersion(arg, pkg.version);
    if (!r.ok) return fail(r.message);
    console.log(r.message);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${r.version}\n`);
  } else if (mode === 'vsix' && arg) {
    const entries = listZipEntries(arg);
    console.log(`${arg} contains ${entries.length} entries:`);
    entries.forEach((e) => console.log(`  ${e}`));
    const r = checkVsixEntries(entries);
    if (!r.ok) {
      return fail(
        [r.unexpected.length ? `Unexpected files in the package: ${r.unexpected.join(', ')}.` : '', r.missing.length ? `Missing files: ${r.missing.join(', ')}.` : '']
          .filter(Boolean)
          .join(' ')
      );
    }
    console.log('The package contains only the expected files.');
  } else {
    fail('Usage: node scripts/check-release.js version <tag> | vsix <file.vsix>');
  }
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = { normalizeTag, checkVersion, checkVsixEntries, listZipEntries, ALLOWED_VSIX_ENTRIES, FORBIDDEN_NAMES };
