// Screenshots of the popup UI (opened as a tab) with sample numbers (the real background answers everything else).
//   node shot-ui.js <width> <height> <name> [domain] [paused]   ->  ui-<name>-front.png / ui-<name>-back.png
const path = require('path');
const { launch, sleep } = require('./common');
const [W, H, NAME, DOMAIN, PAUSED] = [Number(process.argv[2] || 380), Number(process.argv[3] || 720), process.argv[4] || 'x', process.argv[5] || 'news.example.org', process.argv[6]];

(async () => {
  const { browser, extId } = await launch();
  await sleep(3500);
  const p = await browser.newPage();
  await p.setViewport({ width: W, height: H, deviceScaleFactor: 2 });
  await p.evaluateOnNewDocument((domain, paused) => {
    chrome.tabs.query = (q, cb) => cb([{ id: 1, url: 'https://' + domain + '/' }]);
    const orig = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (msg, cb) => {
      if (msg && msg.action === 'get_stats') return cb({ stats: { totalBlocked: 5369, adsBlocked: 2140, trackersBlocked: 2420, recordersBlocked: 310, popupsBlocked: 96, minersBlocked: 3, fingerprintersBlocked: 188, socialBlocked: 212 } });
      if (msg && msg.action === 'get_site_status') return cb({ isWhitelisted: false, siteStats: { total: 23 }, fp: { on: true, reason: null } });
      if (msg && msg.action === 'get_protection_state' && paused) return cb({ enabled: false, resumeAt: Date.now() + 42 * 60000 });
      return orig(msg, cb);
    };
  }, DOMAIN, PAUSED);
  await p.goto(`chrome-extension://${extId}/popup.html`);
  await sleep(1500);
  await p.screenshot({ path: path.join(__dirname, `ui-${NAME}-front.png`) });
  await p.click('#pc-details-btn');
  await sleep(1200);
  await p.screenshot({ path: path.join(__dirname, `ui-${NAME}-back.png`), fullPage: true });
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
