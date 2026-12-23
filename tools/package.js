/**
 * PARASITE CLOUD - PACKAGER
 * Builds dist/parasite-cloud-<version>.zip containing ONLY what the extension needs at runtime
 * (no tests, no list cache, no build scripts, no store assets).
 * The zip is written by Node itself, so this works the same on Windows, macOS and Linux.
 *
 * Run: node tools/package.js
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const OUT_DIR = path.join(ROOT, 'dist');
const STAGE = path.join(OUT_DIR, 'stage');
const ZIP = path.join(OUT_DIR, `parasite-cloud-${manifest.version}.zip`);

const FILES = [
  'manifest.json', 'background.js', 'categories.js', 'selector-utils.js',
  'picker.js', 'cosmetic.js', 'consent.js', 'consent-frame.js', 'challenge.js', 'cosmetic-generic.css',
  'fingerprint-guard.js',
  'popup.html', 'popup.css', 'popup.js', 'welcome.html', 'privacy.html',
  'rules.json', 'rule-meta.json', 'rulesets-info.json', 'cosmetic-generic-index.json', 'cosmetic-meta.json',
  'cosmetic-annoyances-index.json',
  'THIRD_PARTY_LISTS.md', 'LICENSE', 'NAME-AND-ARTWORK.md',
  'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png'
];
const DIRS = ['rulesets', 'cosmetic', 'stubs', 'fonts'];

// the older popup looks (ui-variants/) use another font: pack it only when one of them is active
const popupCss = fs.readFileSync(path.join(ROOT, 'popup.css'), 'utf8');
if (popupCss.includes('ShareTechMono')) FILES.push('ShareTechMono-Regular.ttf', 'ShareTechMono-OFL.txt');

// every local file the pages and their styles load must be in the package too
for (const page of ['popup.html', 'popup.css', 'welcome.html', 'privacy.html']) {
  for (const m of fs.readFileSync(path.join(ROOT, page), 'utf8').matchAll(/(?:src|href)="([^"#:]+)"|url\('([^'#:]+)'\)/g)) {
    const f = m[1] || m[2];
    if (!fs.existsSync(path.join(ROOT, f)) || !(FILES.includes(f) || DIRS.some(d => f.startsWith(d + '/')))) { console.error(`${page} uses a file that is missing or not packaged: ${f}`); process.exit(1); }
  }
}

// ── every file the manifest points to must be in the package ──
const referenced = new Set([
  manifest.background.service_worker,
  manifest.action.default_popup,
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
  ...manifest.declarative_net_request.rule_resources.map(r => r.path),
  ...manifest.content_scripts.flatMap(c => [...(c.js || []), ...(c.css || [])])
]);
const missing = [...referenced].filter(f => !FILES.includes(f) && !DIRS.some(d => f.startsWith(d + '/')));
if (missing.length) { console.error('Referenced by manifest but not packaged:', missing); process.exit(1); }
for (const f of FILES) if (!fs.existsSync(path.join(ROOT, f))) { console.error('Missing file:', f); process.exit(1); }

// dynamically registered scripts (background.js SCRIPT_DEFS) must be packaged too
const bg = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
for (const m of bg.matchAll(/(?:js|css): \['([^']+)'\]/g)) {
  if (!FILES.includes(m[1])) { console.error('Registered by background.js but not packaged:', m[1]); process.exit(1); }
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(STAGE, { recursive: true });
for (const f of FILES) {
  fs.mkdirSync(path.dirname(path.join(STAGE, f)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, f), path.join(STAGE, f));
}
for (const d of DIRS) fs.cpSync(path.join(ROOT, d), path.join(STAGE, d), { recursive: true });

writeZip(STAGE, ZIP);
fs.rmSync(STAGE, { recursive: true, force: true });

const mb = (fs.statSync(ZIP).size / 1048576).toFixed(2);
console.log(`\n${path.relative(ROOT, ZIP)}  ${mb} MB  (v${manifest.version})`);

// ── minimal zip writer (deflate, forward-slash paths, fixed timestamp so the same input gives the same file) ──
function crc32(buf) {
  let c, crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 0xFF;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function listFiles(dir, base = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap(e =>
    e.isDirectory() ? listFiles(path.join(dir, e.name), base + e.name + '/') : [base + e.name]);
}
function writeZip(dir, zipPath) {
  const DOS_TIME = 0, DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1;      // 2026-01-01 00:00
  const parts = [], central = [];
  let offset = 0;
  for (const name of listFiles(dir)) {
    const data = fs.readFileSync(path.join(dir, name));
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const nameBuf = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt16LE(DOS_TIME, 10); head.writeUInt16LE(DOS_DATE, 12); head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(nameBuf.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(DOS_TIME, 12); cen.writeUInt16LE(DOS_DATE, 14); cen.writeUInt32LE(crc32(data), 16);
    cen.writeUInt32LE(packed.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    parts.push(head, nameBuf, packed);
    central.push(cen, nameBuf);
    offset += head.length + nameBuf.length + packed.length;
  }
  const cenSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cenSize, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(zipPath, Buffer.concat([...parts, ...central, end]));
}
