// Bisect which part of fingerprint-guard.js makes CreepJS suspicious: inject variants of the guard into a CLEAN
// browser (no extension) and read CreepJS's stealth / canvas-noise verdicts.   node 11-guard-variants.js [path-to-guard.js]
const fs = require('fs'), path = require('path');
const { launch, sleep, EXT } = require('./common');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
const SRC = fs.readFileSync(process.argv[2] || path.join(EXT, 'fingerprint-guard.js'), 'utf8');

const need = (s, a) => { if (!s.includes(a)) throw new Error('marker not found in guard: ' + a); };
function build({ names, noProxy, noNav, noGlSpoof }) {
  let s = SRC;
  need(s, 'function patchMethod(proto, name, wrap) {');
  s = s.replace('function patchMethod(proto, name, wrap) {', 'function patchMethod(proto, name, wrap) {\n    if (globalThis.__PCV && !globalThis.__PCV.has(name)) return;');
  if (noProxy && s.includes("Object.defineProperty(Function.prototype, 'toString', {")) s = s.replace("Object.defineProperty(Function.prototype, 'toString', {", 'void ({');
  if (noNav) {
    if (s.includes('function patchGetter(proto, name, compute) {')) s = s.replace('function patchGetter(proto, name, compute) {', 'function patchGetter(proto, name, compute) { return;');
    if (s.includes("if (!('globalPrivacyControl' in Navigator.prototype)) {")) s = s.replace("if (!('globalPrivacyControl' in Navigator.prototype)) {", 'if (false) {');
  }
  if (noGlSpoof && s.includes('if (glVendor) {')) s = s.replace('if (glVendor) {', 'if (false) {');
  return `globalThis.__PCV = ${names ? `new Set(${JSON.stringify(names)})` : 'null'};\n` + s;
}

const ALL_NAMES = null;                                                  // everything the guard patches
const CANVAS = ['getContext', 'getImageData', 'toDataURL', 'toBlob'];
const VARIANTS = [
  ['0 none (clean browser)',              null],
  ['1 light guard (as shipped)',          build({ names: ALL_NAMES })],
  ['2 canvas only',                       build({ names: CANVAS, noNav: true })],
  ['3 canvas + readPixels',               build({ names: [...CANVAS, 'readPixels'], noNav: true })],
  ['4 audio only (4 methods)',            build({ names: ['getChannelData', 'copyFromChannel', 'getFloatFrequencyData', 'getFloatTimeDomainData'], noNav: true })],
  ['5 GPC only',                          build({ names: ['__none__'] })],
  ['6 canvas + audio, no GPC',            build({ names: [...CANVAS, 'readPixels', 'getChannelData', 'copyFromChannel', 'getFloatFrequencyData', 'getFloatTimeDomainData'], noNav: true })]
];

async function creep(code) {
  const { browser } = await launch({ withExtension: false });
  const page = await browser.newPage();
  await page.setUserAgent(UA); await page.setViewport({ width: 1280, height: 1000 });
  if (code) await page.evaluateOnNewDocument(code);
  await page.goto('https://abrahamjuliot.github.io/creepjs/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(38000);
  const lines = (await page.evaluate(() => document.body.innerText)).split('\n').map(l => l.trim()).filter(Boolean);
  await browser.close();
  const find = (re) => (lines.find(l => re.test(l)) || '').slice(0, 70);
  return {
    stealth: find(/% stealth/), canvasRender: find(/^rendering:/), ext: find(/^extension:/), cores: find(/^cores:/),
    gpc: find(/^gpc:/), webgl: find(/^ANGLE/).replace(/Direct3D11.*/, '').trim(), headless: find(/% headless/)
  };
}

(async () => {
  for (const [name, code] of VARIANTS) {
    const r = await creep(code);
    console.log(name.padEnd(36), '|', r.stealth.padEnd(20), '|', r.canvasRender.padEnd(26), '|', r.ext.padEnd(24), '|', r.cores, '|', r.gpc);
  }
})().catch(e => { console.error('FAILED', e); process.exit(1); });
