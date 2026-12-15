// Repeat the perf measurement for ONE site several times per mode (single runs are noisy).
// node 10b-perf-repeat.js <url> [runs]
const { launch, sleep } = require('./common');
const URL_ = process.argv[2] || 'https://www.ebay.com/';
const RUNS = Number(process.argv[3] || 5);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

async function measure(browser) {
  const page = await browser.newPage();
  await page.setUserAgent(UA); await page.setViewport({ width: 1366, height: 900 });
  await page.evaluateOnNewDocument(() => {
    window.__lt = 0;
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt += Math.max(0, e.duration - 50); }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
  });
  await page.goto(URL_, { waitUntil: 'load', timeout: 45000 }).catch(() => {});
  await sleep(8000);
  const r = await page.evaluate(() => ({ lt: Math.round(window.__lt), load: Math.round((performance.getEntriesByType('navigation')[0] || {}).loadEventEnd || 0), fcp: Math.round((performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime || 0) }));
  await page.close();
  return r;
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

(async () => {
  const base = await launch({ withExtension: false });
  const ext = await launch(); await sleep(4000);
  const B = [], E = [];
  for (let i = 0; i < RUNS; i++) { B.push(await measure(base.browser)); E.push(await measure(ext.browser)); }
  const show = (n, a) => console.log(`${n.padEnd(5)} longtask ms ${JSON.stringify(a.map(x => x.lt))} median ${med(a.map(x => x.lt))} | load ms median ${med(a.map(x => x.load))} | FCP median ${med(a.map(x => x.fcp))}`);
  console.log(URL_);
  show('BASE', B); show('EXT', E);
  await base.browser.close(); await ext.browser.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
