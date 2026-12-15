// Real-Chrome test of the element picker ("hide an element"), the popup tools and list toggles.
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, sleep } = require('./common');

const PAGE = `<!doctype html><meta charset="utf-8"><title>zapper-page</title>
<style>body{font:16px Arial;margin:20px} .zz-card{width:260px;height:60px;margin:6px;background:#fdd;border:1px solid #c88}
 #promo{width:300px;height:80px;background:#ffd;border:1px solid #cc8;margin:10px} .keep{width:300px;height:40px;background:#dfd}</style>
<body>
<div id="promo"><span id="inner">Special offer!</span></div>
<div class="keep" id="keep">keep me</div>
<div class="zz-card" id="a1">ad one</div><div class="zz-card" id="a2">ad two</div><div class="zz-card" id="a3">ad three</div>
<script>
  window.__clicks = [];
  document.addEventListener('click', e => window.__clicks.push(e.target.id || e.target.className));
  document.getElementById('promo').addEventListener('mousedown', () => window.__clicks.push('promo-mousedown'));
</script>`;
const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(PAGE); }).listen(8770, '127.0.0.1');
const URL_ = 'http://127.0.0.1:8770/';

let fail = 0;
const t = (name, ok, extra = '') => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };
const disp = (page, id) => page.evaluate((i) => getComputedStyle(document.getElementById(i)).display, id);
const center = async (page, id) => page.evaluate((i) => { const r = document.getElementById(i).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, id);

(async () => {
  const { browser, sw, extId } = await launch();
  await sleep(4000);
  const ctl = await browser.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup.html`);
  const send = (m) => ctl.evaluate((msg) => new Promise((res) => chrome.runtime.sendMessage(msg, res)), m);

  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 700 });
  await page.goto(URL_, { waitUntil: 'load' });
  await sleep(1200);
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'http://127.0.0.1:8770/*' }))[0].id);

  // 1. pick #promo's inner span, climb to the parent with ArrowUp, confirm with Enter
  let r = await send({ action: 'start_picker', tabId });
  t('picker starts', r && r.success === true, JSON.stringify(r));
  await sleep(500);
  const c = await center(page, 'inner');
  await page.mouse.move(c.x, c.y);
  await sleep(300);
  await page.screenshot({ path: path.join(__dirname, 'zapper-hover.png') });
  await page.mouse.click(c.x, c.y);
  await sleep(300);
  await page.keyboard.press('ArrowUp');
  await sleep(300);
  await page.screenshot({ path: path.join(__dirname, 'zapper-selected.png') });
  const clicksWhilePicking = await page.evaluate(() => window.__clicks.slice());
  t('picker swallows page clicks and mousedowns (page must not react)', clicksWhilePicking.length === 0, JSON.stringify(clicksWhilePicking));
  await page.keyboard.press('Enter');
  await sleep(800);
  t('Enter hides the selected PARENT (#promo), not just the span', (await disp(page, 'promo')) === 'none');
  t('other elements untouched', (await disp(page, 'keep')) !== 'none' && (await disp(page, 'a1')) !== 'none');
  const rules1 = (await send({ action: 'get_user_rules', domain: '127.0.0.1' })).rules;
  t('rule saved for the site', rules1.length === 1 && rules1[0].selector === '#promo', JSON.stringify(rules1));

  // 2. persists after reload
  await page.reload({ waitUntil: 'load' });
  await sleep(1500);
  t('hidden again after reload (applied at document load)', (await disp(page, 'promo')) === 'none');

  // 3. Escape cancels and releases the page
  await page.evaluate(() => { window.__clicks.length = 0; });
  await send({ action: 'start_picker', tabId });
  await sleep(500);
  const k = await center(page, 'keep');
  await page.mouse.move(k.x, k.y);
  await page.keyboard.press('Escape');
  await sleep(400);
  await page.mouse.click(k.x, k.y);
  await sleep(200);
  t('Escape cancels: the page gets its clicks back', (await page.evaluate(() => window.__clicks.slice())).includes('keep'));
  t('Escape cancels: nothing was hidden', (await disp(page, 'keep')) !== 'none');

  // 3b. other ways out: the button a second time, right-click, the Cancel button in the bar
  const released = async () => {
    await page.evaluate(() => { window.__clicks.length = 0; });
    await page.mouse.click(k.x, k.y);
    await sleep(200);
    return (await page.evaluate(() => window.__clicks.slice())).includes('keep');
  };
  await send({ action: 'start_picker', tabId });
  await sleep(500);
  const again = await send({ action: 'start_picker', tabId });
  await sleep(300);
  t('second click on "Hide element" turns the picker off', again.stopped === true && await released(), JSON.stringify(again));
  const fresh = await send({ action: 'start_picker', tabId });
  await sleep(500);
  t('...and a third click starts it again', fresh.success === true && !fresh.stopped, JSON.stringify(fresh));
  await page.mouse.click(k.x, k.y, { button: 'right' });
  await sleep(300);
  t('right-click leaves the picker', await released());
  t('right-click: nothing was hidden', (await disp(page, 'keep')) !== 'none');
  await send({ action: 'start_picker', tabId });
  await sleep(500);
  // the bar lives in a closed shadow root: find its right edge by probing, Cancel is the last thing in it
  const cancelAt = await page.evaluate(() => {
    const y = window.innerHeight - 40;
    for (let x = window.innerWidth - 2; x > 0; x -= 2) {
      const el = document.elementFromPoint(x, y);
      if (el && el.parentElement === document.documentElement && el.tagName === 'DIV' && !el.id) return { x: x - 30, y };
    }
    return null;
  });
  if (cancelAt) await page.mouse.click(cancelAt.x, cancelAt.y);
  await sleep(300);
  t('Cancel button in the bar leaves the picker', !!cancelAt && await released(), JSON.stringify(cancelAt));

  // 4. "all similar" (S) hides every .zz-card with one rule
  await send({ action: 'start_picker', tabId });
  await sleep(500);
  const a = await center(page, 'a2');
  await page.mouse.move(a.x, a.y);
  await page.mouse.click(a.x, a.y);
  await sleep(300);
  await page.keyboard.press('s');
  await sleep(200);
  await page.keyboard.press('Enter');
  await sleep(800);
  t('S + Enter hides ALL similar elements', (await disp(page, 'a1')) === 'none' && (await disp(page, 'a2')) === 'none' && (await disp(page, 'a3')) === 'none');
  t('...but not the others', (await disp(page, 'keep')) !== 'none');
  const rules2 = (await send({ action: 'get_user_rules', domain: '127.0.0.1' })).rules.map(x => x.selector);
  t('similar rule is a class selector', rules2.includes('div.zz-card'), JSON.stringify(rules2));

  // 5. popup UI (opened as a tab; pretend the page tab is the active one)
  const popup = await browser.newPage();
  await popup.setViewport({ width: 320, height: 560 });
  await popup.evaluateOnNewDocument((id) => {
    chrome.tabs.query = (q, cb) => cb([{ id, url: 'http://127.0.0.1:8770/' }]);
  }, tabId);
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await sleep(1500);
  await popup.screenshot({ path: path.join(__dirname, 'popup-front.png') });
  const front = await popup.evaluate(() => ({
    pickerBtn: !!document.getElementById('btn-picker'), pauseText: document.getElementById('btn-pause').textContent,
    overflow: [...document.querySelectorAll('.pc-card-front button')].some(b => { const r = b.getBoundingClientRect(); return r.right > innerWidth || r.left < 0; })
  }));
  t('popup front: new buttons present and nothing falls off the card', front.pickerBtn && /Pause 1h/.test(front.pauseText) && !front.overflow, JSON.stringify(front));

  await popup.click('#pc-details-btn');
  await sleep(1500);
  await popup.screenshot({ path: path.join(__dirname, 'popup-back.png') });
  const back = await popup.evaluate(() => ({
    lists: [...document.querySelectorAll('#lists-box .list-row')].map(r => r.querySelector('.list-name').firstChild.textContent + ':' + r.querySelector('input').checked + (r.querySelector('input').disabled ? ':locked' : '')),
    rules: [...document.querySelectorAll('#user-rules-box .rule-sel')].map(e => e.textContent)
  }));
  t('popup back: 5 lists, core locked', back.lists.length === 5 && back.lists[0].endsWith('locked'), JSON.stringify(back.lists));
  t('popup back: shows the 2 hidden elements of this site', back.rules.length === 2 && back.rules.includes('#promo'), JSON.stringify(back.rules));

  // 6. list toggle through the UI, verified against Chrome's real engine
  const hostsDomain = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'rulesets', 'hosts.json'), 'utf8'))[0].condition.requestDomains[5];
  const outcome = () => sw.evaluate(async (d) => (await chrome.declarativeNetRequest.testMatchOutcome({ url: `https://${d}/x.js`, type: 'script', initiator: 'https://some-site.example' })).matchedRules.length, hostsDomain);
  const before = await outcome();
  await popup.evaluate(() => { const rows = [...document.querySelectorAll('#lists-box .list-row')]; rows.find(r => /StevenBlack/.test(r.textContent)).querySelector('input').click(); });
  await sleep(800);
  const off = await outcome();
  const enabledNow = await sw.evaluate(async () => (await chrome.declarativeNetRequest.getEnabledRulesets()).sort());
  t(`list toggle (UI): ${hostsDomain} blocked before, allowed after switching StevenBlack off`, before > 0 && off === 0, `before=${before} after=${off} enabled=${enabledNow}`);
  await popup.evaluate(() => { const rows = [...document.querySelectorAll('#lists-box .list-row')]; rows.find(r => /StevenBlack/.test(r.textContent)).querySelector('input').click(); });
  await sleep(800);
  t('list toggle (UI): switching it back on blocks again', (await outcome()) > 0);

  // 7. remove one rule from the popup (✕): the live page shows the element again
  await popup.evaluate(() => document.querySelector('#user-rules-box .rule-x').click());
  await sleep(1000);
  const afterRemove = await send({ action: 'get_user_rules', domain: '127.0.0.1' });
  t('popup ✕ removes the rule from storage', afterRemove.rules.length === 1, JSON.stringify(afterRemove.rules));

  // 8. "Restore all" clears the rest
  await popup.evaluate(() => document.getElementById('btn-clear-rules').click());
  await sleep(800);
  t('Restore all: no rules left', (await send({ action: 'get_user_rules', domain: '127.0.0.1' })).rules.length === 0);

  // 9. Pause 1h from the popup
  await popup.click('#pc-flip-back-btn');
  await sleep(600);
  await popup.click('#btn-pause');
  await sleep(1200);
  const paused = await sw.evaluate(async () => ({ rs: (await chrome.declarativeNetRequest.getEnabledRulesets()).length, alarm: !!(await chrome.alarms.get('pc_resume')) }));
  const pauseText = await popup.evaluate(() => document.getElementById('btn-pause').textContent + ' | ' + document.getElementById('qs-text').textContent);
  t('Pause 1h (UI): everything off, alarm armed, countdown shown', paused.rs === 0 && paused.alarm && /^\s*Resume\s*\| Paused, back in \d+ min$/.test(pauseText), JSON.stringify(paused) + ' ' + pauseText);
  await popup.click('#btn-pause');
  await sleep(1200);
  t('Resume (UI): protection back', (await sw.evaluate(async () => (await chrome.declarativeNetRequest.getEnabledRulesets()).length)) >= 4);

  console.log(fail ? `\n${fail} FAILED` : '\nALL OK');
  await browser.close(); server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAILED:', e); server.close(); process.exit(1); });
