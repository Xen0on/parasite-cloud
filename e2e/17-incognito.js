// Private windows in real Chrome: the extension is allowed in incognito, a page with trackers is opened there,
// and the site's name must not reach chrome.storage (while a normal window's site does, as the control).
const http = require('http');
const { launch, sleep } = require('./common');

const PORT = 8775;
const PAGE = `<!doctype html><meta charset="utf-8"><title>trackers</title><body><p>page</p>
  <script src="https://www.googletagservices.com/tag/js/gpt.js"></script>
  <script src="https://static.hotjar.com/c/hotjar-1.js"></script>
  <img src="https://ad.doubleclick.net/ddm/ad/x.gif"></body>`;
const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(PAGE); }).listen(PORT);

let fail = 0;
const t = (name, ok, extra = '') => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };

(async () => {
  const { browser, extId } = await launch();
  await sleep(3000);

  // allow the extension in incognito (what the user does on chrome://extensions)
  const ext = await browser.newPage();
  await ext.goto('chrome://extensions/');
  // developer mode first: without it Chrome switches an unpacked extension off when it reloads
  await ext.evaluate(() => new Promise((res) => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, res)));
  await sleep(500);
  await ext.evaluate((id) => new Promise((res) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, incognitoAccess: true }, res)), extId);
  await sleep(4000);                                       // Chrome reloads the extension
  const getInfo = () => ext.evaluate((id) => new Promise((res) => chrome.developerPrivate.getExtensionInfo(id, (i) => res({ state: i.state, incognito: i.incognitoAccess.isActive, reasons: JSON.stringify(i.disableReasons) }))), extId);
  let info = await getInfo();
  if (info.state !== 'ENABLED') {                          // the test harness's extension can come back switched off
    console.log('INFO  came back as', JSON.stringify(info), '-> reloading it');
    await ext.evaluate((id) => new Promise((res) => chrome.developerPrivate.reload(id, { failQuietly: true }, () => res(String(chrome.runtime.lastError && chrome.runtime.lastError.message)))), extId).then(m => console.log('INFO  reload:', m));
    await sleep(4000);
    info = await getInfo();
  }
  console.log('INFO  extension after the switch:', JSON.stringify(info));
  await ext.close();

  const ctl = await browser.newPage();
  for (let i = 0; ; i++) {                                 // the extension's pages are unreachable while it reloads
    try { await ctl.goto(`chrome-extension://${extId}/popup.html`); break; }
    catch (e) { if (i >= 10) throw e; await sleep(1000); }
  }
  const send = (msg) => ctl.evaluate((m) => new Promise((res) => chrome.runtime.sendMessage(m, res)), msg);
  const stored = () => ctl.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)));

  // private window: the site is "localhost"
  const priv = await browser.createBrowserContext();
  const pp = await priv.newPage();
  await pp.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' }).catch(() => {});
  await sleep(4500);                                       // blocks counted, delayed save done
  const tabs = await ctl.evaluate(async () => (await chrome.tabs.query({})).map(x => ({ incognito: x.incognito, url: (x.url || '').slice(0, 40) })));
  const sawPrivate = tabs.some(x => x.incognito && x.url.includes('localhost'));
  t('the extension sees the private tab as incognito', sawPrivate, JSON.stringify(tabs));

  let st = await send({ action: 'get_site_status', domain: 'localhost' });
  const total = (await send({ action: 'get_stats' })).stats.totalBlocked;
  t('private window: trackers are blocked and counted', total > 0 && !!st.siteStats && st.siteStats.total > 0, JSON.stringify({ total, site: st.siteStats && st.siteStats.total }));
  let disk = await stored();
  t('private window: the site name is NOT in chrome.storage', !disk.includes('localhost') && disk.includes('parasiteStats'), disk.slice(0, 160));

  // normal window, control: the site is "127.0.0.1" and is expected in the saved per-site counts
  const np = await browser.newPage();
  await np.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' }).catch(() => {});
  await sleep(4500);
  disk = await stored();
  t('normal window (control): its site IS in the saved per-site counts', disk.includes('127.0.0.1'), '');
  t('... and the private site is still not there', !disk.includes('localhost'), '');

  await priv.close();
  await sleep(1500);
  st = await send({ action: 'get_site_status', domain: 'localhost' });
  t('private window closed: its per-site count is forgotten', st.siteStats === null, JSON.stringify(st.siteStats));

  await browser.close();
  server.close();
  console.log(fail ? `\n${fail} FAILED` : '\nALL OK');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
