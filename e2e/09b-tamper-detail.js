// Dump CreepJS's list of detected "lies" (which APIs it thinks are tampered) for base vs extension.
const fs = require('fs'), path = require('path');
const { launch, sleep } = require('./common');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

async function run(mode) {
  const { browser } = await launch({ withExtension: mode === 'ext' });
  if (mode === 'ext') await sleep(4000);
  const page = await browser.newPage();
  await page.setUserAgent(UA); await page.setViewport({ width: 1280, height: 1000 });
  await page.goto('https://abrahamjuliot.github.io/creepjs/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(40000);
  const text = await page.evaluate(() => document.body.innerText);
  fs.writeFileSync(path.join(__dirname, `creep-${mode}.txt`), text);
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const idx = lines.map((l, i) => (/lie/i.test(l) ? i : -1)).filter(i => i >= 0);
  console.log(`== ${mode}: ${lines.length} lines, ${idx.length} lines mention "lie"`);
  const seen = new Set();
  for (const i of idx) { const chunk = lines.slice(Math.max(0, i - 1), i + 3).join(' | '); if (!seen.has(chunk)) { seen.add(chunk); console.log('  ' + chunk.slice(0, 220)); } if (seen.size > 25) break; }
  const sections = lines.filter(l => /^(Worker|Navigator|Canvas|WebGL|Audio|Screen|Fonts|CSS|Headless|Resistance|Window|Math|Console Errors|Status|DOMRect|SVG)\b/.test(l)).slice(0, 30);
  console.log('  sections:', sections.join(' || ').slice(0, 600));
  await browser.close();
}
(async () => { await run('base'); await run('ext'); })().catch(e => { console.error('FAILED', e); process.exit(1); });
