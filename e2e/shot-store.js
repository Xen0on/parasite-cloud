// Chrome Web Store graphics -> ../store/  (screenshots 1280x800, promo tile 440x280).
// The popup is photographed from the real extension with sample numbers; store/compose.html lays it out.
//   node shot-store.js
const path = require('path');
const { pathToFileURL } = require('url');
const { launch, sleep, EXT } = require('./common');
const STORE = path.join(EXT, 'store');

(async () => {
  const { browser, extId } = await launch();
  await sleep(3500);

  // 1. the popup itself, transparent background, with sample numbers
  const p = await browser.newPage();
  await p.setViewport({ width: 328, height: 556, deviceScaleFactor: 2 });
  await p.evaluateOnNewDocument(() => {
    chrome.tabs.query = (q, cb) => cb([{ id: 1, url: 'https://news.example.org/' }]);
    const orig = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (msg, cb) => {
      if (msg && msg.action === 'get_stats') return cb({ stats: { totalBlocked: 5369, adsBlocked: 2140, trackersBlocked: 2420, recordersBlocked: 310, popupsBlocked: 96, minersBlocked: 3, fingerprintersBlocked: 188, socialBlocked: 212 } });
      if (msg && msg.action === 'get_site_status') return cb({ isWhitelisted: false, siteStats: { total: 23 }, fp: { on: true, reason: null } });
      return orig(msg, cb);
    };
  });
  await p.goto(`chrome-extension://${extId}/popup.html`);
  await p.addStyleTag({ content: 'html, body { background: transparent !important; }' });
  await sleep(1500);
  await p.screenshot({ path: path.join(STORE, 'orb-front.png'), omitBackground: true });
  await p.click('#pc-details-btn');
  await sleep(1200);
  await p.screenshot({ path: path.join(STORE, 'orb-back.png'), omitBackground: true });
  await p.close();

  // 2. composed screenshots and the promo tile
  const compose = pathToFileURL(path.join(STORE, 'compose.html')).href;
  for (const [shot, w, h, file] of [['front', 1280, 800, 'screenshot-1-orb.png'], ['back', 1280, 800, 'screenshot-2-details.png'], ['tile', 440, 280, 'promo-tile-440x280.png']]) {
    const c = await browser.newPage();
    await c.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await c.goto(`${compose}?shot=${shot}`);
    await c.evaluate(() => document.fonts.ready);
    await sleep(400);
    await c.screenshot({ path: path.join(STORE, file) });
    await c.close();
  }

  // 3. the welcome page as it is
  const w = await browser.newPage();
  await w.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await w.goto(`chrome-extension://${extId}/welcome.html`);
  await sleep(1200);
  await w.screenshot({ path: path.join(STORE, 'screenshot-3-welcome.png') });
  await w.evaluate(() => document.querySelectorAll('dl')[1].scrollIntoView());
  await sleep(300);
  await w.screenshot({ path: path.join(STORE, 'screenshot-4-what-gets-blocked.png') });

  await browser.close();
  console.log('saved to store/: screenshot-1..4, promo-tile-440x280.png');
})().catch(e => { console.error(e); process.exit(1); });
