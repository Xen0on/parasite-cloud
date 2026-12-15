// How detectable are our fingerprint patches? CreepJS lists "lies" (tampered browser APIs) and a trust score,
// which is the same kind of evidence bot-protection (DataDome, PerimeterX...) uses.
const fs = require('fs'), path = require('path');
const { launch, sleep } = require('./common');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

async function run(mode) {
  const { browser } = await launch({ withExtension: mode === 'ext' });
  if (mode === 'ext') await sleep(4000);
  const page = await browser.newPage();
  await page.setUserAgent(UA); await page.setViewport({ width: 1280, height: 1000 });
  await page.goto('https://abrahamjuliot.github.io/creepjs/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(35000);
  const res = await page.evaluate(() => {
    const t = document.body.innerText.replace(/[ \t]+/g, ' ');
    const pick = (re) => { const m = t.match(re); return m ? m[0].replace(/\s+/g, ' ').slice(0, 160) : null; };
    return {
      trust: pick(/trust score[^\n]*\n?[^\n]*/i),
      lies: pick(/lies[^\n]*/i),
      liesAll: [...t.matchAll(/(\d+)\s+lie/gi)].map(m => m[0]).slice(0, 12),
      headless: pick(/headless[^\n]*/i),
      stealth: pick(/stealth[^\n]*/i),
      len: t.length,
      lieLines: t.split('\n').filter(l => /lie|tamper|proxy|toString/i.test(l)).slice(0, 40)
    };
  });
  await page.screenshot({ path: path.join(__dirname, `creep-${mode}.png`), fullPage: false });
  fs.writeFileSync(path.join(__dirname, `creep-${mode}.json`), JSON.stringify(res, null, 1));
  console.log(`== ${mode}`, JSON.stringify({ trust: res.trust, lies: res.lies, liesAll: res.liesAll, headless: res.headless, stealth: res.stealth }, null, 1));
  console.log(res.lieLines.join('\n'));
  await browser.close();
}
(async () => { await run('base'); await run('ext'); })().catch(e => { console.error('FAILED', e); process.exit(1); });
