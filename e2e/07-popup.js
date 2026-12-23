// Toolbar popup: configuration in real Chrome + the real popup window (size, nothing cut off, no scrollbars).
// The size checks need a real screen: run with HEADFUL=1. Headless Chrome has a small virtual screen and
// squeezes the popup (510px high instead of 560), so there they are skipped.
const path = require('path');
const { launch, sleep } = require('./common');

let fail = 0;
const HEADFUL = !!process.env.HEADFUL;
const t = (name, ok, extra = '') => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };

(async () => {
  const { browser, sw, extId } = await launch();
  await sleep(4000);

  const cfg = await sw.evaluate(async () => ({
    popup: await chrome.action.getPopup({}),
    sidePanelApi: typeof chrome.sidePanel
  }));
  t('icon click opens popup.html as a toolbar popup', cfg.popup === `chrome-extension://${extId}/popup.html`, JSON.stringify(cfg.popup));
  t('no side panel API left (permission removed)', cfg.sidePanelApi === 'undefined', cfg.sidePanelApi);

  // a normal page in front, then open the popup the way a click on the icon does
  const page = await browser.newPage();
  await page.goto('https://example.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.bringToFront();
  const opened = await sw.evaluate(async () => { try { await chrome.action.openPopup(); return 'ok'; } catch (e) { return String(e); } });
  t('chrome.action.openPopup() succeeds', opened === 'ok', opened);

  const target = await browser.waitForTarget(x => x.url() === `chrome-extension://${extId}/popup.html`, { timeout: 10000 }).catch(() => null);
  t('the popup window exists', !!target);
  if (target) {
    const p = await target.asPage();
    await sleep(1200);
    const m = await p.evaluate(() => {
      const root = document.querySelector('.pc-popup-root').getBoundingClientRect();
      const de = document.documentElement;
      const parts = [...document.querySelectorAll('.pc-card-front, .pc-card-front *')].map(e => e.getBoundingClientRect()).filter(r => r.width && r.height);
      return {
        vw: innerWidth, vh: innerHeight,
        root: [Math.round(root.left), Math.round(root.top), Math.round(root.right), Math.round(root.bottom)],
        minLeft: Math.round(Math.min(...parts.map(r => r.left))), maxRight: Math.round(Math.max(...parts.map(r => r.right))),
        minTop: Math.round(Math.min(...parts.map(r => r.top))), maxBottom: Math.round(Math.max(...parts.map(r => r.bottom))),
        scrollX: de.scrollWidth > innerWidth, scrollY: de.scrollHeight > innerHeight,
        blocked: (document.getElementById('pc-blocked-display') || {}).textContent
      };
    });
    console.log('     popup metrics: ' + JSON.stringify(m));
    t('popup has a real size within Chrome\'s 800x600 limit', m.vw >= 300 && m.vw <= 800 && m.vh >= 400 && m.vh <= 600, `(${m.vw}x${m.vh})`);
    if (HEADFUL) {
      t('the whole front face is inside the popup (nothing cut off)', m.minLeft >= 0 && m.minTop >= 0 && m.maxRight <= m.vw && m.maxBottom <= m.vh);
      t('no scrollbars', !m.scrollX && !m.scrollY);
    } else console.log('SKIP  cut-off and scrollbar checks (headless squeezes the popup; run with HEADFUL=1)');
    t('the popup talks to the background (a counter is shown)', /^\d[\d,. ]*$/.test(String(m.blocked || '').trim()), JSON.stringify(m.blocked));
    await p.screenshot({ path: path.join(__dirname, 'popup-front.png') });
    // back face
    await p.click('#pc-details-btn');
    await sleep(1000);
    const back = await p.evaluate(() => ({ scrollX: document.documentElement.scrollWidth > innerWidth, vw: innerWidth, vh: innerHeight }));
    t('back face: popup keeps its size, no sideways scrolling', back.vw === m.vw && back.vh === m.vh && !back.scrollX, JSON.stringify(back));
    await p.screenshot({ path: path.join(__dirname, 'popup-back.png') });
  }

  console.log(fail ? `\n${fail} FAILED` : '\nALL OK');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAILED:', e); process.exit(1); });
