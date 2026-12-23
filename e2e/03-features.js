// Step 4: real-Chrome feature tests against a local page: fingerprint guard on/off, whitelist, pause,
// iframes, popup UI numbers, stub redirect for analytics. Uses a local server on 127.0.0.1.
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, sleep, EXT } = require('./common');

const PAGE = `<!doctype html><meta charset="utf-8"><title>feature-page</title><body>
<canvas id="c" width="240" height="60"></canvas>
<iframe id="f" srcdoc="<canvas id='c2' width='200' height='50'></canvas>"></iframe>
<iframe id="f2" src="/inner.html"></iframe>
<script>
  function fp() {
    const c = document.getElementById('c'); const x = c.getContext('2d');
    x.textBaseline = 'top'; x.font = '16px Arial'; x.fillStyle = '#f60'; x.fillText('Cwm fjordbank glyphs vext quiz', 4, 8);
    return c.toDataURL();
  }
  window.__fp = fp();
  window.__gpc = navigator.globalPrivacyControl === true;
  window.__hwc = navigator.hardwareConcurrency;
  window.__toStr = Function.prototype.toString.call(HTMLCanvasElement.prototype.toDataURL);
</script></body>`;
const INNER = `<!doctype html><body><canvas id="c" width="240" height="60"></canvas><script>
  const c = document.getElementById('c'); const x = c.getContext('2d');
  x.textBaseline = 'top'; x.font = '16px Arial'; x.fillStyle = '#f60'; x.fillText('Cwm fjordbank glyphs vext quiz', 4, 8);
  window.__fp = c.toDataURL(); window.__gpc = navigator.globalPrivacyControl === true;
</script></body>`;
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(u === '/inner.html' ? INNER : PAGE);
}).listen(8768, '127.0.0.1');

let fail = 0;
const t = (name, ok, extra = '') => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };

(async () => {
  // baseline without extension: the "real" fingerprint
  const base = await launch({ withExtension: false });
  const bp = await base.browser.newPage();
  await bp.goto('http://127.0.0.1:8768/', { waitUntil: 'load' });
  const baseline = await bp.evaluate(() => ({ fp: window.__fp, hwc: window.__hwc, gpc: window.__gpc, toStr: window.__toStr }));
  const baseInner = await (await bp.frames().find(f => f.url().endsWith('/inner.html'))).evaluate(() => window.__fp);
  await base.browser.close();

  const { browser, sw, extId } = await launch();
  await sleep(4000);
  const ask = (msg) => sw.evaluate((m) => new Promise((res) => chrome.runtime.sendMessage(m, res)), msg);   // note: SW cannot message itself
  // an extension page can: use popup.html opened as a tab to talk to the background
  const ctl = await browser.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup.html`);
  const send = (msg) => ctl.evaluate((m) => new Promise((res) => chrome.runtime.sendMessage(m, res)), msg);

  async function load() {
    const p = await browser.newPage();
    await p.goto('http://127.0.0.1:8768/', { waitUntil: 'load' });
    await sleep(800);
    const main = await p.evaluate(() => ({ fp: window.__fp, hwc: window.__hwc, gpc: window.__gpc, toStr: window.__toStr }));
    const inner = await p.frames().find(f => f.url().endsWith('/inner.html')).evaluate(() => ({ fp: window.__fp, gpc: window.__gpc }));
    return { p, main, inner };
  }

  // 1. guard active by default
  let r = await load();
  t('guard: canvas fingerprint differs from the unprotected browser', r.main.fp !== baseline.fp);
  t('guard: also inside an iframe (all_frames)', r.inner.fp !== baseInner, '');
  t('guard: Global Privacy Control signal is on (main + iframe)', r.main.gpc === true && r.inner.gpc === true && baseline.gpc === false);
  t('guard: does NOT fake hardwareConcurrency (a main-thread / Worker mismatch is what bot protection looks for)', r.main.hwc === baseline.hwc, `(real ${baseline.hwc}, now ${r.main.hwc})`);
  t('guard: patched function still looks native', /\[native code\]/.test(r.main.toStr));
  const fpOn = r.main.fp;
  await r.p.close();

  // 2. whitelist -> guard is off after reload
  const wl = await send({ action: 'whitelist_site', domain: '127.0.0.1' });
  await sleep(1500);
  r = await load();
  t('whitelist accepted', wl && wl.success === true);
  t('whitelisted site: fingerprint is the real one again', r.main.fp === baseline.fp);
  t('whitelisted site: no GPC injection, hwc untouched', r.main.gpc === false && r.main.hwc === baseline.hwc);
  const sc = await sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).map(s => JSON.stringify(s.excludeMatches)));
  t('registered scripts carry the exclusion', sc.every(x => x.includes('127.0.0.1')), sc[0]);
  await r.p.close();

  // 3. remove from whitelist -> protection returns
  await send({ action: 'unwhitelist_site', domain: '127.0.0.1' });
  await sleep(1500);
  r = await load();
  t('after un-whitelisting: guard is back', r.main.fp !== baseline.fp);
  await r.p.close();

  // 4. pause -> scripts unregistered, rulesets off
  await send({ action: 'toggle_protection', enabled: false });
  await sleep(1500);
  r = await load();
  const paused = await sw.evaluate(async () => ({ rs: await chrome.declarativeNetRequest.getEnabledRulesets(), sc: (await chrome.scripting.getRegisteredContentScripts()).length }));
  t('paused: guard off', r.main.fp === baseline.fp);
  t('paused: all rulesets disabled, scripts unregistered', paused.rs.length === 0 && paused.sc === 0, JSON.stringify(paused));
  await r.p.close();
  await send({ action: 'toggle_protection', enabled: true });
  await sleep(1500);
  r = await load();
  t('resumed: guard + rulesets back', r.main.fp !== baseline.fp);
  await r.p.close();

  // 5. generic cosmetic CSS + stub redirects on a page with fake ad/analytics content
  const p = await browser.newPage();
  const stubTest = await new Promise(async (resolve) => {
    const s2 = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(`<!doctype html><body>
      <ins class="adsbygoogle" id="ad1" style="display:block;width:300px;height:100px">ad</ins>
      <div id="div-gpt-ad-1" style="width:300px;height:100px">ad</div>
      <div id="keep" style="width:300px;height:50px">content</div>
      <script>window.dataLayer = window.dataLayer || [];</script>
      <script src="https://www.googletagmanager.com/gtm.js?id=GTM-TEST"></script>
      <script src="https://www.google-analytics.com/analytics.js"></script>
      <script>window.__done = true;</script></body>`); }).listen(8769, '127.0.0.1');
    await p.goto('http://127.0.0.1:8769/', { waitUntil: 'load' });
    await sleep(1500);
    const res = await p.evaluate(() => ({
      adHidden: getComputedStyle(document.getElementById('ad1')).display === 'none',
      gptHidden: getComputedStyle(document.getElementById('div-gpt-ad-1')).display === 'none',
      keepVisible: getComputedStyle(document.getElementById('keep')).display !== 'none',
      gaStub: typeof window.ga === 'function' && window.ga.loaded === true,
      gtmStub: typeof window.gtag === 'function' && !!window.google_tag_manager,
      pageScriptRan: window.__done === true
    }));
    s2.close(); resolve(res);
  });
  t('cosmetic: generic ad containers hidden at document_start', stubTest.adHidden && stubTest.gptHidden);
  t('cosmetic: normal content kept', stubTest.keepVisible);
  t('stubs: GA / GTM requests redirected to neutered stubs (use_dynamic_url works)', stubTest.gaStub && stubTest.gtmStub, JSON.stringify(stubTest));
  t('page scripts after the stubs still run', stubTest.pageScriptRan);
  await p.close();

  // 6. popup numbers: open a news page, then ask the popup logic like a user would
  const news = await browser.newPage();
  await news.goto('https://www.theguardian.com/international', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await sleep(8000);
  await news.bringToFront();
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: '*://www.theguardian.com/*' }))[0].id);
  const matches = await sw.evaluate(async (id) => {
    const r = await chrome.declarativeNetRequest.getMatchedRules({ tabId: id });
    return r.rulesMatchedInfo.length;
  }, tabId);
  const rep = await send({ action: 'report_tab_matches', tabId, infos: await sw.evaluate(async (id) => (await chrome.declarativeNetRequest.getMatchedRules({ tabId: id })).rulesMatchedInfo.map(m => ({ ruleId: m.rule.ruleId, rulesetId: m.rule.rulesetId, timeStamp: m.timeStamp })), tabId) });
  const stats = await send({ action: 'get_stats' });
  const site = await send({ action: 'get_site_status', domain: 'theguardian.com' });
  console.log(`INFO  guardian: matched rules ${matches}, counted ${rep.added}, total stats ${stats.stats.totalBlocked}, site ${JSON.stringify(site.siteStats && site.siteStats.total)}`);
  t('stats: real matches are counted and attributed to the site', stats.stats.totalBlocked > 0 && site.siteStats && site.siteStats.total > 0);

  console.log(fail ? `\n${fail} FAILED` : '\nALL OK');
  await browser.close(); server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAILED:', e); server.close(); process.exit(1); });
