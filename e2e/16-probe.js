// Probe one or more sites over time: is the page a bot wall, is a cookie banner still on screen, what did our
// consent script do. Runs each URL first WITHOUT and then WITH the extension (order: node 16-probe.js ext-first <urls> flips it).
//   node 16-probe.js [ext-only|ext-first] <url> [more urls...]
const { launch, sleep } = require('./common');
const args = process.argv.slice(2);
const extFirst = args[0] === 'ext-first';
const URLS = args.filter(a => /^https?:/.test(a));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
const BANNERS = ['#onetrust-banner-sdk', '#CybotCookiebotDialog', '#didomi-host', '.fc-consent-root', '#usercentrics-root',
  '[id^="sp_message_container_"]', '.qc-cmp2-container', '#cookie-notice', '[class*="cookie-banner" i]', '[class*="consent" i][role="dialog"]', 'ytd-consent-bump-v2-lightbox', 'tp-yt-paper-dialog'];

function snapshot(sel) {
  const vis = [];
  for (const s of sel) for (const el of document.querySelectorAll(s)) {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (r.width > 40 && r.height > 20 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05) { vis.push(s); break; }
  }
  const st = document.getElementById('parasite-consent-style');
  return {
    title: document.title.slice(0, 40), text: ((document.body && document.body.innerText) || '').length,
    dd: !!document.querySelector('iframe[src*="captcha-delivery.com"], script[src*="captcha-delivery.com"]'),
    banners: vis, overflow: document.body ? getComputedStyle(document.body).overflow : '-',
    ourStyle: st ? st.textContent.slice(0, 160) : null
  };
}

async function run(withExt) {
  const { browser } = await launch({ withExtension: withExt });
  if (withExt) await sleep(4000);
  for (const url of URLS) {
    const page = await browser.newPage();
    await page.setUserAgent(UA); await page.setViewport({ width: 1366, height: 900 });
    let navs = 0;
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });
    try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }); } catch (e) { console.log('  nav error', e.message.slice(0, 60)); }
    for (const at of [3, 8, 14]) {
      await sleep(at === 3 ? 3000 : at === 8 ? 5000 : 6000);
      let s; try { s = await page.evaluate(snapshot, BANNERS); } catch (e) { s = { err: e.message.slice(0, 50) }; }
      console.log(`${withExt ? 'EXT ' : 'BASE'} ${new URL(url).hostname} @${at}s navs=${navs} ${JSON.stringify(s)}`);
    }
    await page.close();
  }
  await browser.close();
}

(async () => {
  for (const withExt of args.includes('ext-only') ? [true] : extFirst ? [true, false] : [false, true]) await run(withExt);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
