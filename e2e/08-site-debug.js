// Debug one site: what do we block there, which rule is responsible, and does the page still work?
// node 08-site-debug.js <url> [more urls...]      (compares: no extension vs extension)
const fs = require('fs'), path = require('path');
const { launch, sleep, EXT } = require('./common');

const URLS = process.argv.slice(2).length ? process.argv.slice(2) : ['https://allegro.pl/'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
const manifest = JSON.parse(fs.readFileSync(EXT + '/manifest.json', 'utf8'));
const rulesets = {};
for (const rs of manifest.declarative_net_request.rule_resources) {
  rulesets[rs.id] = new Map(JSON.parse(fs.readFileSync(EXT + '/' + rs.path, 'utf8')).map(r => [r.id, r]));
}
const describe = (m) => (m || []).map(x => {
  const r = rulesets[x.rulesetId] && rulesets[x.rulesetId].get(x.ruleId);
  const c = (r && r.condition) || {};
  const what = c.urlFilter || c.regexFilter || (c.requestDomains ? `host list (${c.requestDomains.length} hosts)` : '?');
  return `${x.rulesetId}#${x.ruleId} ${r ? r.action.type : '?'} "${String(what).slice(0, 90)}"${c.domainType ? ' ' + c.domainType : ''}${c.initiatorDomains ? ' initiators=' + c.initiatorDomains.slice(0, 3) : ''}`;
}).join(' ; ');

async function visit(browser, url, withExt, sw) {
  const page = await browser.newPage();
  await page.setUserAgent(UA); await page.setViewport({ width: 1366, height: 900 });
  const rec = { requests: 0, failed: [], blocked: [], consoleErrors: [], statuses: {} };
  page.on('request', () => rec.requests++);
  page.on('response', (r) => { const s = Math.floor(r.status() / 100) + 'xx'; rec.statuses[s] = (rec.statuses[s] || 0) + 1; });
  page.on('requestfailed', (r) => {
    const e = (r.failure() || {}).errorText;
    const item = { url: r.url(), type: r.resourceType(), initiator: page.url(), err: e };
    if (e === 'net::ERR_BLOCKED_BY_CLIENT') rec.blocked.push(item); else rec.failed.push(item);
  });
  page.on('console', (m) => { if (m.type() === 'error') rec.consoleErrors.push(m.text().slice(0, 140)); });
  const t0 = Date.now();
  try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 }); await sleep(12000); } catch (e) { rec.error = e.message.slice(0, 80); }
  rec.ms = Date.now() - t0;
  rec.title = await page.title().catch(() => '');
  rec.finalUrl = page.url();
  Object.assign(rec, await page.evaluate(() => ({
    textLen: (document.body && document.body.innerText || '').length,
    imgsLoaded: [...document.images].filter(i => i.complete && i.naturalWidth > 0).length,
    imgsTotal: document.images.length,
    height: document.documentElement.scrollHeight,
    bodyStart: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 160)
  })).catch(() => ({})));
  await page.screenshot({ path: path.join(__dirname, `debug-${withExt ? 'ext' : 'base'}-${new URL(url).hostname}.png`) }).catch(() => {});
  if (withExt) {
    for (const b of rec.blocked) {
      const m = await sw.evaluate(async (u, ty, ini) => {
        try { return (await chrome.declarativeNetRequest.testMatchOutcome({ url: u, type: ty === 'xhr' || ty === 'fetch' ? 'xmlhttprequest' : ty, initiator: new URL(ini).origin })).matchedRules; } catch (e) { return []; }
      }, b.url, b.type, b.initiator);
      b.rule = describe(m);
    }
  }
  await page.close();
  return rec;
}

(async () => {
  const base = await launch({ withExtension: false });
  const ext = await launch();
  await sleep(4000);
  for (const url of URLS) {
    console.log('\n==================== ' + url);
    const b = await visit(base.browser, url, false);
    const e = await visit(ext.browser, url, true, ext.sw);
    const row = (n, r) => console.log(`${n.padEnd(5)} requests=${r.requests} http=${JSON.stringify(r.statuses)} failed=${r.failed.length} blocked=${r.blocked.length} textLen=${r.textLen} imgs=${r.imgsLoaded}/${r.imgsTotal} height=${r.height} ${r.ms}ms${r.error ? ' ERR ' + r.error : ''}\n      title="${r.title}" final=${r.finalUrl.slice(0, 80)}\n      start="${r.bodyStart}"`);
    row('BASE', b); row('EXT', e);
    console.log('\nblocked on this site by the extension:');
    const grouped = {};
    for (const x of e.blocked) { const h = new URL(x.url).hostname; (grouped[h] = grouped[h] || []).push(x); }
    for (const [h, list] of Object.entries(grouped)) console.log(` ${h} x${list.length} [${list[0].type}] ${list[0].url.slice(0, 100)}\n      <- ${list[0].rule}`);
    if (e.consoleErrors.length) console.log('\nconsole errors with extension (first 5):\n  ' + e.consoleErrors.slice(0, 5).join('\n  '));
  }
  await base.browser.close(); await ext.browser.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
