// 9.7 hardening, checked in real Chrome against local pages:
//  - whitelist = dynamic DNR rules (no session leftovers), stats saved on change (no repeating alarm)
//  - an open panel is updated by a push from the background (no polling)
//  - generic cosmetic filters on a page that inserts thousands of nodes
//  - cookie banners: the page's own scroll lock is left alone after a normal reject, removed after a forced hide
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, sleep, EXT } = require('./common');

const PORT = 8773;
const BASE = `http://127.0.0.1:${PORT}`;

// two EasyList generic selectors of the plain ".class" kind, taken from the shipped index
const index = JSON.parse(fs.readFileSync(path.join(EXT, 'cosmetic-generic-index.json'), 'utf8'));
const plain = Object.keys(index.c).filter(k => /^[a-z][a-z0-9_-]{5,30}$/i.test(k) && index.c[k].length === 1 && index.c[k][0] === '.' + k);
const [CLS_EARLY, CLS_LATE] = [plain[10], plain[plain.length - 10]];

const PAGES = {
  '/generic': `<!doctype html><meta charset="utf-8"><title>generic</title><body>
    <div id="early" class="${CLS_EARLY}">early ad</div><p id="keep">content</p>
    <script>
      addEventListener('load', () => setTimeout(() => {
        const frag = document.createDocumentFragment();
        for (let i = 0; i < 4000; i++) { const d = document.createElement('div'); d.className = 'row r' + (i % 700); d.textContent = 'row ' + i; frag.appendChild(d); }
        const late = document.createElement('div'); late.id = 'late'; late.className = '${CLS_LATE}'; late.textContent = 'late ad'; frag.appendChild(late);
        document.body.appendChild(frag);
      }, 300));
    </script></body>`,

  // a web app that keeps the body unscrollable on purpose; its cookie banner closes itself on "reject"
  '/consent-ok': `<!doctype html><meta charset="utf-8"><title>consent-ok</title><style>html,body{overflow:hidden;height:100%}</style><body>
    <div id="app" style="height:100%;overflow:auto"><p style="height:3000px">app</p></div>
    <div id="cookie-banner" class="cookie-consent" style="position:fixed;bottom:0;left:0;right:0;background:#eee;padding:20px">
      We use cookies. <button id="acc">Accept all</button> <button id="rej">Reject all</button></div>
    <script>
      document.getElementById('rej').onclick = () => { window.__choice = 'reject'; document.getElementById('cookie-banner').remove(); };
      document.getElementById('acc').onclick = () => { window.__choice = 'accept'; document.getElementById('cookie-banner').remove(); };
    </script></body>`,

  // a banner that cannot be rejected and locks scrolling until it is answered
  '/consent-stuck': `<!doctype html><meta charset="utf-8"><title>consent-stuck</title><style>html,body{overflow:hidden}</style><body>
    <p style="height:3000px">article</p>
    <div id="cookie-wall" class="gdpr-consent-wall" style="position:fixed;inset:0;background:#fff;padding:40px">
      Cookies! <button id="acc">Accept all</button></div>
    <script>document.getElementById('acc').onclick = () => { window.__choice = 'accept'; };</script></body>`,

  // "reject optional cookies" wording in several languages (Reddit's dialog); ?t=<label>
  '/consent-optional': `<!doctype html><meta charset="utf-8"><title>consent-optional</title><body><p>feed</p>
    <div id="data-protection-consent-dialog" style="display:contents"><div style="position:fixed;bottom:0;right:0;background:#eee;padding:20px">
      <button id="rej"></button> <button id="acc">Accept all</button></div></div>
    <script>
      document.getElementById('rej').textContent = new URLSearchParams(location.search).get('t');
      for (const id of ['rej', 'acc']) document.getElementById(id).onclick = () => { window.__choice = id; document.getElementById('data-protection-consent-dialog').remove(); };
    </script></body>`,

  // names that say nothing: the dialog can only be recognised by its text (gov.pl, wp.pl, pracuj.pl)
  '/spoken-reject': `<!doctype html><meta charset="utf-8"><title>spoken-reject</title><body><p>page</p>
    <div id="cb2-x" style="position:fixed;inset:20% 20%;background:#fff">Dbamy o Twoją prywatność. Wykorzystujemy pliki cookie.
      <button onclick="window.__choice='reject';this.parentElement.remove()">Odrzuć</button><button>Spersonalizuj</button><button onclick="window.__choice='accept'">Zezwól na wszystkie</button></div></body>`,
  '/spoken-stuck': `<!doctype html><meta charset="utf-8"><title>spoken-stuck</title><body style="overflow:hidden!important"><div id="page" style="filter:blur(6px)"><p style="height:3000px">article</p></div>
    <dialog id="d">Cenimy Twoją prywatność. Pliki cookie i 1040 partnerów. <button>Dostosuj</button><button onclick="window.__choice='accept'">Akceptuję i przechodzę do serwisu</button></dialog>
    <script>document.getElementById('d').showModal();</script></body>`,
  '/not-consent': `<!doctype html><meta charset="utf-8"><title>not-consent</title><body><p>shop</p>
    <div id="invite" role="dialog" style="position:fixed;inset:30%;background:#fff">Anna invited you to three shared folders. <button>Accept all</button><button>Later</button></div>
    <form id="signup" style="position:fixed;bottom:0;background:#eee">Our partner programme uses cookies. <button type="button">Sign up</button></form></body>`,

  // Sourcepoint pins the page while its message is open (The Guardian): message without a plain reject button
  '/sp-pinned': `<!doctype html><meta charset="utf-8"><title>sp-pinned</title>
    <style>html.sp-message-open body{position:fixed!important;overflow:hidden!important;width:100%}</style><body><p style="height:3000px">article</p>
    <div id="sp_message_container_77" style="display:block;position:fixed;inset:0;background:#fff">subscribe or accept</div>
    <script>document.documentElement.className = 'sp-message-open';</script></body>`,

  '/trackers': `<!doctype html><meta charset="utf-8"><title>trackers</title><body><p>page</p>
    <script src="https://www.googletagservices.com/tag/js/gpt.js"></script>
    <script src="https://static.hotjar.com/c/hotjar-1.js"></script>
    <img src="https://ad.doubleclick.net/ddm/ad/x.gif"></body>`,

  '/blank': '<!doctype html><title>blank</title><body>blank</body>'
};

// Sourcepoint-style banner: disguised container (random id) around a cross-origin message iframe
const spPage = (id) => `<!doctype html><meta charset="utf-8"><title>sp</title><style>html,body{overflow:hidden}</style><body><p style="height:3000px">article</p>
  <div id="x9f3kq7-0x2e" role="dialog" aria-modal="true" aria-labelledby="sp_message_iframe_${id}" style="display:block;position:fixed;inset:0;background:#fff">
    <iframe title="SP Consent Message" src="http://localhost:${PORT}/index.html?hasCsp=true&message_id=${id}&consentUUID=null" style="width:100%;height:100%;border:0"></iframe></div>
  <script>addEventListener('message', (e) => { window.__sp = e.data; document.getElementById('x9f3kq7-0x2e').style.display = 'none'; document.documentElement.style.overflow = 'auto'; document.body.style.overflow = 'auto'; });</script></body>`;
const spButton = (type, answer, label) =>
  `<button class="message-component message-button sp_choice_type_${type}" onclick="parent.postMessage(&quot;${answer}&quot;, &quot;*&quot;)">${label}</button>`;
const spFrame = (withReject) => `<!doctype html><meta charset="utf-8"><body>
  ${spButton(11, 'accept', 'Accept all')}
  ${withReject ? spButton(13, 'reject', 'Reject all') : spButton(9, 'subscribe', 'Reject all and subscribe')}
  ${spButton(12, 'options', 'Options')}</body>`;

const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  res.writeHead(200, { 'Content-Type': 'text/html' });
  if (u === '/index.html') return res.end(spFrame(/message_id=5/.test(req.url)));
  if (u === '/sp-reject') return res.end(spPage(5));
  if (u === '/sp-paywall') return res.end(spPage(9));
  res.end(PAGES[u] || PAGES['/blank']);
}).listen(PORT);        // 127.0.0.1 = the page, localhost = the consent iframe (another origin)

let fail = 0;
const t = (name, ok, extra = '') => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };
const shown = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none'; }, sel);

(async () => {
  const { browser, sw, extId } = await launch();
  await sleep(4000);
  const ctl = await browser.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup.html`);
  const send = (msg) => ctl.evaluate((m) => new Promise((res) => chrome.runtime.sendMessage(m, res)), msg);

  // ── whitelist rules are dynamic ──
  await send({ action: 'whitelist_site', domain: 'whitelisted.example' });
  let rules = await sw.evaluate(async () => ({
    dyn: (await chrome.declarativeNetRequest.getDynamicRules()).map(r => [r.id, r.action.type, r.priority]),
    ses: (await chrome.declarativeNetRequest.getSessionRules()).length
  }));
  t('whitelist: two dynamic allow rules, no session rules', JSON.stringify(rules) === JSON.stringify({ dyn: [[10000, 'allow', 10], [10001, 'allow', 10]], ses: 0 }), JSON.stringify(rules));
  const outcome = await sw.evaluate(() => chrome.declarativeNetRequest.testMatchOutcome({
    url: 'https://ad.doubleclick.net/x.js', initiator: 'https://whitelisted.example', type: 'script' }));
  t('whitelist: a tracker requested by the whitelisted site is allowed by Chrome', (outcome.matchedRules || []).some(r => r.rulesetId === '_dynamic'), JSON.stringify(outcome.matchedRules));
  await send({ action: 'unwhitelist_site', domain: 'whitelisted.example' });
  rules = await sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).length);
  t('un-whitelist: dynamic rules gone', rules === 0, String(rules));

  // ── an open panel follows new blocks without polling; stats are saved on change ──
  const before = Number(await ctl.$eval("#val-session-blocked", e => e.textContent.replace(/\D/g, "")));
  const tp = await browser.newPage();
  await tp.goto(`${BASE}/trackers`, { waitUntil: 'load' }).catch(() => {});
  await sleep(4500);
  const after = Number(await ctl.$eval("#val-session-blocked", e => e.textContent.replace(/\D/g, "")));
  t('panel: the session counter moved by itself after a page blocked trackers', after > before, `(${before} -> ${after})`);
  const saved = await sw.evaluate(async () => ({
    total: ((await chrome.storage.local.get('parasiteStats')).parasiteStats || {}).totalBlocked || 0,
    alarms: (await chrome.alarms.getAll()).map(a => a.name)
  }));
  t('stats: written to storage soon after the change', saved.total > 0, `(saved total ${saved.total})`);
  t('stats: no repeating alarm keeps the service worker awake', !saved.alarms.includes('save_stats'), JSON.stringify(saved.alarms));
  await tp.close();

  // ── generic cosmetic filters, page inserting 4000 nodes at once ──
  const gp = await browser.newPage();
  await gp.goto(`${BASE}/generic`, { waitUntil: 'load' });
  await sleep(3000);
  const g = { early: await shown(gp, '#early'), late: await shown(gp, '#late'), keep: await shown(gp, '#keep'), rows: await gp.$$eval('.row', r => r.length) };
  t(`generic filters: ad present at load is hidden (.${CLS_EARLY})`, g.early === false);
  t(`generic filters: ad inserted later among 4000 nodes is hidden (.${CLS_LATE})`, g.late === false && g.rows === 4000);
  t('generic filters: normal content stays', g.keep === true);
  await gp.close();

  // ── cookie banners and the page's scroll lock ──
  const ok = await browser.newPage();
  await ok.goto(`${BASE}/consent-ok`, { waitUntil: 'load' });
  await sleep(3000);
  let c = await ok.evaluate(() => ({ choice: window.__choice, banner: !!document.getElementById('cookie-banner'), overflow: getComputedStyle(document.body).overflow }));
  t('consent: "Reject all" clicked, never "Accept"', c.choice === 'reject' && c.banner === false, JSON.stringify(c));
  t('consent: a page that is unscrollable on purpose is left alone after the reject', c.overflow === 'hidden', c.overflow);

  for (const label of ['Odrzuć opcjonalne pliki cookie', 'Optionale Cookies ablehnen', 'Refuser les cookies facultatifs', 'Rechazar las cookies opcionales', 'Rifiuta i cookie opzionali', 'Optionele cookies weigeren', 'Reject optional cookies']) {
    const o = await browser.newPage();
    await o.goto(`${BASE}/consent-optional?t=${encodeURIComponent(label)}`, { waitUntil: 'load' });
    await sleep(1800);
    const choice = await o.evaluate(() => window.__choice || null);
    t(`consent: "${label}" is pressed`, choice === 'rej', String(choice));
    await o.close();
  }

  const sr = await browser.newPage();
  await sr.goto(`${BASE}/spoken-reject`, { waitUntil: 'load' });
  await sleep(2000);
  let sv = await sr.evaluate(() => window.__choice || null);
  t('consent by text: "Odrzuć" found in a dialog with meaningless names', sv === 'reject', String(sv));
  await sr.close();
  const ss = await browser.newPage();
  await ss.goto(`${BASE}/spoken-stuck`, { waitUntil: 'load' });
  await sleep(6500);
  sv = await ss.evaluate(() => { scrollTo(0, 900); const d = document.getElementById('d'); return { choice: window.__choice || null, shown: d.open || d.getClientRects().length > 0, y: scrollY, blur: getComputedStyle(document.getElementById('page')).filter }; });
  t('consent by text: no reject button -> dialog closed after a few seconds, page scrolls and is sharp, "accept" not pressed', sv.choice === null && !sv.shown && sv.y > 800 && sv.blur === 'none', JSON.stringify(sv));
  await ss.close();
  const nc = await browser.newPage();
  await nc.goto(`${BASE}/not-consent`, { waitUntil: 'load' });
  await sleep(13000);
  sv = await nc.evaluate(() => ['invite', 'signup'].map(i => document.getElementById(i).getClientRects().length > 0));
  t('consent by text: an ordinary "Accept all" dialog and a sign-up box are left alone', sv[0] && sv[1], JSON.stringify(sv));
  await nc.close();

  const pinned = await browser.newPage();
  await pinned.goto(`${BASE}/sp-pinned`, { waitUntil: 'load' });
  await pinned.bringToFront();
  for (const [when, wait] of [['while the hidden message is still open', 1500], ['after it was removed', 12000]]) {
    await sleep(wait);
    const y = await pinned.evaluate(() => { scrollTo(0, 0); scrollTo(0, 900); return { y: scrollY, pos: getComputedStyle(document.body).position }; });
    t(`consent (Sourcepoint): the pinned page scrolls ${when}`, y.y > 800 && y.pos === 'static', JSON.stringify(y));
  }
  await pinned.close();

  // Sourcepoint: reject inside the cross-origin frame; "reject and subscribe" is never pressed
  const sp = await browser.newPage();
  await sp.goto(`${BASE}/sp-reject`, { waitUntil: 'load' });
  const pay = await browser.newPage();
  await pay.goto(`${BASE}/sp-paywall`, { waitUntil: 'load' });
  await sp.bringToFront();
  await sleep(3000);
  c = await sp.evaluate(() => ({ answer: window.__sp || null, box: getComputedStyle(document.getElementById('x9f3kq7-0x2e')).display, overflow: getComputedStyle(document.body).overflow }));
  t('consent (Sourcepoint iframe): "Reject all" pressed inside the frame, banner closed by the platform', c.answer === 'reject' && c.box === 'none' && c.overflow === 'auto', JSON.stringify(c));

  const stuck = await browser.newPage();
  await stuck.goto(`${BASE}/consent-stuck`, { waitUntil: 'load' });
  await sleep(13000);                                    // the script gives a banner 10 s to offer a reject button
  c = await stuck.evaluate(() => ({ choice: window.__choice || null, wall: getComputedStyle(document.getElementById('cookie-wall')).display, overflow: getComputedStyle(document.body).overflow }));
  t('consent: a wall without a reject button is hidden, "Accept" is not clicked', c.choice === null && c.wall === 'none', JSON.stringify(c));
  t('consent: ... and its scroll lock is removed', c.overflow === 'auto', c.overflow);

  c = await pay.evaluate(() => ({ answer: window.__sp || null, box: getComputedStyle(document.getElementById('x9f3kq7-0x2e')).display, overflow: getComputedStyle(document.body).overflow }));
  t('consent (Sourcepoint iframe): no plain reject -> nothing pressed ("reject and subscribe" is a paywall), disguised banner hidden', c.answer === null && c.box === 'none' && c.overflow === 'auto', JSON.stringify(c));
  c = await sp.evaluate(() => { const st = document.getElementById('parasite-consent-style'); return st ? st.textContent : ''; });
  t('consent (Sourcepoint iframe): a banner the platform closed itself is not force-hidden afterwards', !/display:none/.test(c), c.slice(0, 80));

  await browser.close();
  server.close();
  console.log(fail ? `\n${fail} FAILED` : '\nALL OK');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
