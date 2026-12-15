// Visit REAL sites known for bot protection (DataDome / PerimeterX / Cloudflare) with the extension loaded and see
// whether our detector recognises a challenge page when one shows up (headless Chrome often triggers them).
const { launch, sleep } = require('./common');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
const SITES = ['https://www.leboncoin.fr/', 'https://www.zillow.com/', 'https://www.walmart.com/', 'https://nowsecure.nl/', 'https://www.ticketmaster.com/',
  'https://www.footlocker.com/', 'https://www.hermes.com/', 'https://www.seloger.com/', 'https://allegro.pl/', 'https://www.vinted.pl/'];

(async () => {
  const { browser, sw, extId } = await launch();
  await sleep(4000);
  const ctl = await browser.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup.html`);
  const status = (d) => ctl.evaluate((dom) => new Promise((res) => chrome.runtime.sendMessage({ action: 'get_site_status', domain: dom }, res)), d);
  for (const url of SITES) {
    const host = new URL(url).hostname.replace(/^www\./, '');
    const page = await browser.newPage();
    await page.setUserAgent(UA); await page.setViewport({ width: 1280, height: 800 });
    let navs = 0;
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });
    let err = '';
    try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }); await sleep(13000); } catch (e) { err = e.message.slice(0, 50); }
    const info = await page.evaluate(() => ({
      title: document.title.slice(0, 50),
      textLen: ((document.body && document.body.innerText) || '').length,
      ddFrame: !!document.querySelector('iframe[src*="captcha-delivery.com"]'),
      px: !!document.querySelector('#px-captcha, .px-captcha-container'),
      cf: /^(just a moment|attention required)/i.test(document.title)
    })).catch(() => ({}));
    const st = await status(host);
    console.log(`${host.padEnd(20)} title="${info.title}" text=${info.textLen} wall:${info.ddFrame ? 'datadome ' : ''}${info.px ? 'px ' : ''}${info.cf ? 'cloudflare' : ''}${!info.ddFrame && !info.px && !info.cf ? 'none' : ''}  navigations=${navs}  guard=${JSON.stringify(st.fp)} ${err}`);
    await page.close();
  }
  await browser.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
