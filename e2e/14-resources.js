// CPU time and memory of the WHOLE browser (all processes) with and without the extension.
// 10 heavy sites opened one after another and kept open (like a real browsing session), then 30 s idle.
// node 14-resources.js base|ext   -> resources-<mode>.json     then: node 14-resources.js compare
const fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const { launch, sleep } = require('./common');
const MODE = process.argv[2] || 'ext';
const SITES = ['https://www.amazon.com/', 'https://www.ebay.com/', 'https://www.reddit.com/', 'https://edition.cnn.com/', 'https://www.onet.pl/',
  'https://www.olx.pl/', 'https://www.booking.com/', 'https://weather.com/', 'https://www.theguardian.com/international', 'https://www.imdb.com/'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

if (MODE === 'compare') {
  const b = JSON.parse(fs.readFileSync(path.join(__dirname, 'resources-base.json'), 'utf8'));
  const e = JSON.parse(fs.readFileSync(path.join(__dirname, 'resources-ext.json'), 'utf8'));
  const row = (label, bv, ev, unit) => console.log(`${label.padEnd(44)} ${String(bv).padStart(8)} ${unit}  ->  ${String(ev).padStart(8)} ${unit}   (${ev <= bv ? '' : '+'}${(100 * (ev - bv) / bv).toFixed(0)}%)`);
  row('CPU time while loading 10 sites', b.cpuLoad, e.cpuLoad, 's');
  row('CPU time during 30 s idle with them open', b.cpuIdle, e.cpuIdle, 's');
  row('CPU time total', b.cpuLoad + b.cpuIdle, e.cpuLoad + e.cpuIdle, 's');
  row('memory (working set, all processes)', b.memMB, e.memMB, 'MB');
  row('network transferred while loading', b.kb, e.kb, 'KB');
  console.log('\nper process type, CPU seconds:');
  for (const k of Object.keys({ ...b.byType, ...e.byType })) console.log(`  ${k.padEnd(14)} ${String((b.byType[k] || 0).toFixed(1)).padStart(7)} -> ${String((e.byType[k] || 0).toFixed(1)).padStart(7)}`);
  console.log('\nprocesses at the end: ' + b.procCount + ' -> ' + e.procCount);
  process.exit(0);
}

const cpuByType = async (cdp) => {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  const byType = {}; let total = 0;
  for (const p of processInfo) { byType[p.type] = (byType[p.type] || 0) + p.cpuTime; total += p.cpuTime; }
  return { total, byType, count: processInfo.length };
};
const memMB = (dir) => {
  // every Chrome process of this browser carries the unique profile folder name in its command line
  const tag = path.basename(dir);
  const ps = "$all = Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -like '*" + tag + "*' }; " +
    "[math]::Round((($all | Measure-Object WorkingSetSize -Sum).Sum)/1MB, 0)";
  return Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', ps]).toString().trim());
};

(async () => {
  const { browser, userDataDir } = await launch({ withExtension: MODE === 'ext' });
  if (MODE === 'ext') await sleep(4000);
  const cdp = await browser.target().createCDPSession();
  await sleep(2000);
  const start = await cpuByType(cdp);
  let bytes = 0;
  const pages = [];
  for (const url of SITES) {
    const page = await browser.newPage();
    await page.setUserAgent(UA); await page.setViewport({ width: 1366, height: 900 });
    page.on('response', (r) => { const l = r.headers()['content-length']; if (l) bytes += Number(l); });
    await page.goto(url, { waitUntil: 'load', timeout: 45000 }).catch(() => {});
    await sleep(4000);
    pages.push(page);
  }
  const afterLoad = await cpuByType(cdp);
  const memLoaded = memMB(userDataDir);
  await sleep(30000);                                   // idle with all tabs open (timers, ads, observers)
  const afterIdle = await cpuByType(cdp);
  const out = {
    cpuLoad: +(afterLoad.total - start.total).toFixed(1), cpuIdle: +(afterIdle.total - afterLoad.total).toFixed(1),
    memMB: memLoaded, kb: Math.round(bytes / 1024), procCount: afterIdle.count,
    byType: Object.fromEntries(Object.entries(afterIdle.byType).map(([k, v]) => [k, v - (start.byType[k] || 0)]))
  };
  fs.writeFileSync(path.join(__dirname, `resources-${MODE}.json`), JSON.stringify(out, null, 1));
  console.log(MODE, JSON.stringify(out));
  await browser.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
