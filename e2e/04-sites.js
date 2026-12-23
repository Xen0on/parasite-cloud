// Step 3: real browsing. node e2e-3-sites.js base|ext   -> results-<mode>.json (+ screenshots in ext mode)
const fs = require('fs'), path = require('path');
const { launch, sleep } = require('./common');

const MODE = process.argv[2] || 'ext';
const SITES = [
  'https://www.bbc.com/news', 'https://edition.cnn.com/', 'https://www.theguardian.com/international', 'https://www.nytimes.com/',
  'https://www.dailymail.co.uk/home/index.html', 'https://www.forbes.com/', 'https://www.cnet.com/', 'https://www.imdb.com/',
  'https://www.onet.pl/', 'https://www.wp.pl/', 'https://www.interia.pl/', 'https://www.gazeta.pl/', 'https://tvn24.pl/',
  'https://allegro.pl/', 'https://www.olx.pl/', 'https://www.ceneo.pl/',
  'https://www.reddit.com/', 'https://www.youtube.com/', 'https://www.twitch.tv/', 'https://en.wikipedia.org/wiki/Web_tracking',
  'https://github.com/', 'https://stackoverflow.com/questions', 'https://www.amazon.com/', 'https://www.ebay.com/',
  'https://www.booking.com/', 'https://medium.com/', 'https://weather.com/', 'https://www.linkedin.com/', 'https://www.facebook.com/',
  'https://open.spotify.com/', 'https://www.netflix.com/', 'https://www.google.com/search?q=cheap+flights', 'https://duckduckgo.com/?q=laptops',
  'https://www.espn.com/', 'https://www.pcgamer.com/', 'https://www.tomshardware.com/'
];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
const BANNER_SELECTORS = ['#onetrust-banner-sdk', '#onetrust-consent-sdk', '#CybotCookiebotDialog', '#didomi-host', '.fc-consent-root', '#usercentrics-root',
  '[id^="sp_message_container_"]', '.qc-cmp2-container', '#cookie-notice', '.cky-consent-container', '[class*="cookie-banner" i]', '[class*="consent" i][role="dialog"]'];

function visible(selList) {
  const out = [];
  for (const s of selList) {
    for (const el of document.querySelectorAll(s)) {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      if (r.width > 40 && r.height > 20 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05) { out.push(s); break; }
    }
  }
  return out;
}

(async () => {
  const { browser } = await launch({ withExtension: MODE === 'ext' });
  if (MODE === 'ext') await sleep(4000);
  const shotsDir = path.join(__dirname, 'shots'); fs.mkdirSync(shotsDir, { recursive: true });
  const results = [];
  let n = 0;
  for (const url of SITES) {
    n++;
    const page = await browser.newPage();
    await page.setUserAgent(UA);
    await page.setViewport({ width: 1280, height: 900 });
    const rec = { url, requests: 0, blocked: 0, blockedHosts: {}, consoleErrors: 0, pageErrors: 0, logs: [] };
    page.on('request', () => rec.requests++);
    page.on('requestfailed', (req) => {
      if ((req.failure() || {}).errorText === 'net::ERR_BLOCKED_BY_CLIENT') {
        rec.blocked++;
        try { const h = new URL(req.url()).hostname; rec.blockedHosts[h] = (rec.blockedHosts[h] || 0) + 1; } catch (e) {}
      }
    });
    page.on('console', (m) => {
      if (m.type() === 'error') rec.consoleErrors++;
      const t = m.text();
      if (t.includes('Parasite Cloud')) rec.logs.push(t.slice(0, 120));
    });
    page.on('pageerror', () => rec.pageErrors++);
    const t0 = Date.now();
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await sleep(9000);                                       // let trackers, ads and consent banners show up
      rec.finalUrl = page.url();
      Object.assign(rec, await page.evaluate((visibleSrc, sels) => {
        const visible = new Function('selList', 'return (' + visibleSrc + ')(selList)');
        const text = (document.body && document.body.innerText || '');
        return {
          title: document.title.slice(0, 80), textLen: text.length,
          imgs: document.images.length, links: document.links.length, height: document.documentElement.scrollHeight,
          banners: visible(sels),
          ourStyle: !!document.getElementById('parasite-consent-style'),
          overflowLocked: getComputedStyle(document.body || document.documentElement).overflow === 'hidden'
        };
      }, visible.toString(), BANNER_SELECTORS));
      if (MODE === 'ext') await page.screenshot({ path: path.join(shotsDir, String(n).padStart(2, '0') + '.png') });
    } catch (e) { rec.error = e.message.slice(0, 100); }
    rec.ms = Date.now() - t0;
    results.push(rec);
    process.stdout.write(`[${MODE}] ${n}/${SITES.length} ${new URL(url).hostname} req=${rec.requests} blocked=${rec.blocked} ${rec.error ? 'ERR ' + rec.error : ''}\n`);
    await page.close();
  }
  fs.writeFileSync(path.join(__dirname, `results-${MODE}.json`), JSON.stringify(results, null, 1));
  await browser.close();
})().catch(e => { console.error('FAILED:', e); process.exit(1); });
