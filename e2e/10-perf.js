// Performance cost of the extension on heavy real pages: long tasks (main-thread blocking), FCP, load time.
// node 10-perf.js base|ext  -> perf-<mode>.json     then: node 10-perf.js compare
const fs = require('fs'), path = require('path');
const { launch, sleep } = require('./common');
const MODE = process.argv[2] || 'ext';
const SITES = ['https://www.amazon.com/', 'https://www.ebay.com/', 'https://www.reddit.com/', 'https://edition.cnn.com/', 'https://www.onet.pl/',
  'https://www.olx.pl/', 'https://www.booking.com/', 'https://weather.com/', 'https://www.theguardian.com/international', 'https://www.imdb.com/'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

if (MODE === 'compare') {
  const b = JSON.parse(fs.readFileSync(path.join(__dirname, 'perf-base.json'), 'utf8'));
  const e = JSON.parse(fs.readFileSync(path.join(__dirname, 'perf-ext.json'), 'utf8'));
  const bu = Object.fromEntries(b.map(r => [r.url, r]));
  const pad = (s, n) => String(s).padEnd(n);
  console.log(pad('site', 22), 'longtask ms base→ext   FCP ms base→ext   load ms base→ext   transferred KB base→ext');
  let sb = 0, se = 0;
  for (const r of e) {
    const x = bu[r.url] || {};
    sb += x.longTaskMs || 0; se += r.longTaskMs || 0;
    console.log(pad(new URL(r.url).hostname.replace(/^www\./, ''), 22), pad(`${x.longTaskMs} → ${r.longTaskMs}`, 22), pad(`${x.fcp} → ${r.fcp}`, 18), pad(`${x.load} → ${r.load}`, 19), `${x.kb} → ${r.kb}`);
  }
  console.log(`\nsum of long tasks: base ${sb} ms → ext ${se} ms`);
  process.exit(0);
}

(async () => {
  const { browser } = await launch({ withExtension: MODE === 'ext' });
  if (MODE === 'ext') await sleep(4000);
  const out = [];
  for (const url of SITES) {
    const page = await browser.newPage();
    await page.setUserAgent(UA); await page.setViewport({ width: 1366, height: 900 });
    await page.evaluateOnNewDocument(() => {
      window.__lt = 0;
      try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt += Math.max(0, e.duration - 50); }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
    });
    let bytes = 0;
    page.on('response', async (r) => { try { const l = r.headers()['content-length']; if (l) bytes += Number(l); } catch (e) {} });
    const rec = { url };
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 45000 });
      await sleep(8000);
      Object.assign(rec, await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0] || {};
        const fcp = (performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime;
        return { longTaskMs: Math.round(window.__lt), fcp: Math.round(fcp || 0), load: Math.round(nav.loadEventEnd || 0), dcl: Math.round(nav.domContentLoadedEventEnd || 0) };
      }));
      rec.kb = Math.round(bytes / 1024);
    } catch (e) { rec.error = e.message.slice(0, 60); rec.longTaskMs = rec.fcp = rec.load = rec.kb = -1; }
    out.push(rec);
    process.stdout.write(`[${MODE}] ${new URL(url).hostname} longtask=${rec.longTaskMs} fcp=${rec.fcp} load=${rec.load}\n`);
    await page.close();
  }
  fs.writeFileSync(path.join(__dirname, `perf-${MODE}.json`), JSON.stringify(out, null, 1));
  await browser.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
