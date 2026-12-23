// Real Chrome: fingerprint guard per site — on everywhere by default, user switch, automatic switch-off
// after a bot-check page (one reload, no loop), and NO false alarms on ordinary pages with a captcha widget.
// Pages are served through request interception, so the extension sees the real hostnames.
const { launch, sleep } = require('./common');

const fpPage = (extra = '') => `<!doctype html><meta charset="utf-8"><title>shop</title><body>
<ins class="adsbygoogle" id="ad1" style="display:block;width:300px;height:60px">ad</ins>
<canvas id="c" width="240" height="60"></canvas>${extra}
<script>
  const c = document.getElementById('c'), x = c.getContext('2d');
  x.textBaseline = 'top'; x.font = '16px Arial'; x.fillStyle = '#f60'; x.fillText('Cwm fjordbank glyphs vext quiz', 4, 8);
  window.__fp = c.toDataURL();
</script></body>`;

const DATADOME_WALL = `<!doctype html><meta charset="utf-8"><title>wall.example</title><body>
<p>Please confirm you are human</p><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=abc" width="400" height="300"></iframe></body>`;
const LONG_TEXT = ('This is a normal, long article about nothing in particular. ').repeat(30);
const LOGIN_WITH_CAPTCHA = `<!doctype html><meta charset="utf-8"><title>Login</title><body><h1>Sign in</h1><p>${LONG_TEXT}</p>
<iframe src="https://www.google.com/recaptcha/api2/anchor?k=x" width="300" height="80"></iframe>
<iframe src="https://hcaptcha.com/1/api.js" width="10" height="10"></iframe></body>`;
const DD_BUT_LONG = `<!doctype html><meta charset="utf-8"><title>Blog</title><body><p>${LONG_TEXT}</p><iframe src="https://geo.captcha-delivery.com/captcha/?x=1"></iframe></body>`;
const CLOUDFLARE = `<!doctype html><meta charset="utf-8"><title>Just a moment...</title><body><div id="challenge-running">Checking your browser…</div></body>`;

let fail = 0;
const t = (name, ok, extra = '') => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };

// serve: map URL -> html;  everything not in the map: empty 200 for third-party iframes, real network otherwise
async function serve(page, map, hits) {
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = req.url();
    if (u.endsWith('/favicon.ico')) return req.respond({ status: 204 });
    const key = Object.keys(map).find(k => u === k);          // exact page URL only (iframes / assets are handled below)
    if (key) { hits[key] = (hits[key] || 0) + 1; return req.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: map[key] }); }
    if (/captcha-delivery|recaptcha|hcaptcha/.test(u)) return req.respond({ status: 200, contentType: 'text/html', body: '<html></html>' });
    return req.continue();
  });
}

(async () => {
  // reference fingerprint: the same page in a browser without the extension
  const base = await launch({ withExtension: false });
  const bp = await base.browser.newPage();
  await serve(bp, { 'https://anywhere.example/': fpPage() }, {});
  await bp.goto('https://anywhere.example/', { waitUntil: 'load' });
  const baseFp = await bp.evaluate(() => window.__fp);
  await base.browser.close();

  const { browser, sw, extId } = await launch();
  await sleep(4000);
  const ctl = await browser.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup.html`);
  const send = (m) => ctl.evaluate((msg) => new Promise((res) => chrome.runtime.sendMessage(msg, res)), m);

  async function visit(url, html, wait = 1500) {
    const p = await browser.newPage();
    const hits = {};
    await serve(p, { [url]: html }, hits);
    await p.goto(url, { waitUntil: 'load' });
    await sleep(wait);
    return { p, hits };
  }
  const fp = (p) => p.evaluate(() => window.__fp);
  const adHidden = (p) => p.evaluate(() => getComputedStyle(document.getElementById('ad1')).display === 'none');

  // 1. no built-in exceptions: a shop starts with the guard ON; the user's OFF leaves the browser APIs untouched
  let v = await visit('https://allegro.pl/', fpPage());
  t('allegro.pl: guard is ON by default, like everywhere', (await fp(v.p)) !== baseFp);
  await v.p.close();
  let r = await send({ action: 'set_fp_site', domain: 'allegro.pl', enabled: false });
  await sleep(1200);
  v = await visit('https://allegro.pl/', fpPage());
  t('user switch OFF -> real fingerprint, nothing patched', r.success && (await fp(v.p)) === baseFp, JSON.stringify(r.fp));
  t('... ad blocking / cosmetics stay ON there', await adHidden(v.p));
  t('... browser APIs completely untouched (no GPC property, canvas function is the original)', await v.p.evaluate(() => HTMLCanvasElement.prototype.toDataURL.toString() === 'function toDataURL() { [native code] }' && navigator.globalPrivacyControl === undefined));
  await v.p.close();
  v = await visit('https://www.allegro.pl/kategoria/laptopy', fpPage());
  t('... www / sub-pages are covered too', (await fp(v.p)) === baseFp);
  await v.p.close();

  // 2. an ordinary site has the guard ON
  v = await visit('https://news-example.org/', fpPage());
  t('ordinary site: guard ON (fingerprint differs)', (await fp(v.p)) !== baseFp);
  t('ordinary site: patched canvas function still reports [native code], keeps its name, length and no prototype', await v.p.evaluate(() => { const f = HTMLCanvasElement.prototype.toDataURL; return f.toString().includes('[native code]') && f.name === 'toDataURL' && f.length === 0 && !f.hasOwnProperty('prototype'); }));
  await v.p.close();

  // 3. and back on
  r = await send({ action: 'set_fp_site', domain: 'allegro.pl', enabled: true });
  await sleep(1200);
  v = await visit('https://allegro.pl/', fpPage());
  t('user switch back ON -> guard active again', r.success && (await fp(v.p)) !== baseFp, JSON.stringify(r.fp));
  await v.p.close();

  // 4. automatic detection of a bot-check page: guard off for the site + exactly ONE reload
  v = await visit('https://wall.example/', DATADOME_WALL, 6000);
  const stAuto = await send({ action: 'get_site_status', domain: 'wall.example' });
  t('DataDome-style wall: detected, guard switched off for the site', stAuto.fp.on === false && stAuto.fp.reason === 'auto', JSON.stringify(stAuto.fp));
  t('...and the page was reloaded exactly once (no reload loop)', v.hits['https://wall.example/'] === 2, `requests to the page: ${v.hits['https://wall.example/']}`);
  await v.p.close();
  v = await visit('https://wall.example/', fpPage());
  t('...the next visit has no guard', (await fp(v.p)) === baseFp);
  await v.p.close();

  v = await visit('https://cf.example/', CLOUDFLARE, 5000);
  t('Cloudflare "Just a moment...": detected too', (await send({ action: 'get_site_status', domain: 'cf.example' })).fp.reason === 'auto');
  await v.p.close();

  // 5. no false alarms
  v = await visit('https://login.example/', LOGIN_WITH_CAPTCHA, 6000);
  t('normal login page with reCAPTCHA / hCaptcha widgets: NOT treated as a bot wall', (await send({ action: 'get_site_status', domain: 'login.example' })).fp.on === true);
  await v.p.close();
  v = await visit('https://blog.example/', DD_BUT_LONG, 6000);
  t('long article that merely embeds a captcha-delivery iframe: NOT a wall', (await send({ action: 'get_site_status', domain: 'blog.example' })).fp.on === true && v.hits['https://blog.example/'] === 1);
  await v.p.close();

  // 6. whitelisted sites are never touched by the detector
  await send({ action: 'whitelist_site', domain: 'trusted-wall.example' });
  await sleep(1200);
  v = await visit('https://trusted-wall.example/', DATADOME_WALL, 5000);
  t('whitelisted site showing a wall: left alone, no reload', v.hits['https://trusted-wall.example/'] === 1);
  await v.p.close();

  console.log(fail ? `\n${fail} FAILED` : '\nALL OK');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAILED:', e); process.exit(1); });
