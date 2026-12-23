/**
 * Switch the toolbar popup UI between saved variants.
 *   node tools/use-ui.js                 # list variants, show which one is active
 *   node tools/use-ui.js dark-orb        # copy ui-variants/dark-orb/popup.{html,css,js} over the active files
 *   node tools/use-ui.js green-aero      # ... the green Frutiger Aero / Winamp one
 *   node tools/use-ui.js --save <name>   # save the CURRENT popup.* as a new variant (or overwrite one)
 * Rebuild the package afterwards: node tools/package.js
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const VARIANTS = path.join(ROOT, 'ui-variants');
const FILES = ['popup.html', 'popup.css', 'popup.js'];
const hash = (dir) => crypto.createHash('sha1').update(FILES.map(f => fs.readFileSync(path.join(dir, f))).join('\u0000')).digest('hex');

const list = () => fs.readdirSync(VARIANTS, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
const arg = process.argv[2];

if (arg === '--save') {
  const name = (process.argv[3] || '').replace(/[^a-z0-9._-]/gi, '');
  if (!name) { console.error('usage: node tools/use-ui.js --save <name>'); process.exit(1); }
  const dest = path.join(VARIANTS, name);
  fs.mkdirSync(dest, { recursive: true });
  for (const f of FILES) fs.copyFileSync(path.join(ROOT, f), path.join(dest, f));
  console.log(`saved current popup.* as ui-variants/${name}`);
  process.exit(0);
}

if (!arg) {
  const active = hash(ROOT);
  for (const v of list()) console.log(`${hash(path.join(VARIANTS, v)) === active ? '* ' : '  '}${v}`);
  if (!list().some(v => hash(path.join(VARIANTS, v)) === active)) console.log('  (the active popup.* matches no saved variant: save it with --save <name>)');
  process.exit(0);
}

const src = path.join(VARIANTS, arg);
if (!fs.existsSync(src)) { console.error('no such variant: ' + arg + '  (have: ' + list().join(', ') + ')'); process.exit(1); }
if (!list().some(v => hash(path.join(VARIANTS, v)) === hash(ROOT))) {
  console.error('The active popup.* is not saved as a variant yet; save it first:  node tools/use-ui.js --save <name>'); process.exit(1);
}
for (const f of FILES) fs.copyFileSync(path.join(src, f), path.join(ROOT, f));
console.log('active UI is now: ' + arg + '   (run node tools/package.js to rebuild the zip)');
