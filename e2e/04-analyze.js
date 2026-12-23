const fs = require('fs');
const base = JSON.parse(fs.readFileSync(__dirname + '/results-base.json', 'utf8'));
const ext = JSON.parse(fs.readFileSync(__dirname + '/results-ext.json', 'utf8'));
const byUrl = Object.fromEntries(base.map(r => [r.url, r]));
const pad = (s, n) => String(s).padEnd(n).slice(0, n);
console.log(pad('site', 26), 'req base→ext', ' blocked', ' text base→ext (ratio)', ' banner base→ext', ' flags');
let totBase = 0, totExt = 0, totBlocked = 0, suspects = [];
const topHosts = {};
for (const e of ext) {
  const b = byUrl[e.url] || {};
  const host = new URL(e.url).hostname.replace(/^www\./, '');
  totBase += b.requests || 0; totExt += e.requests || 0; totBlocked += e.blocked || 0;
  for (const [h, c] of Object.entries(e.blockedHosts || {})) topHosts[h] = (topHosts[h] || 0) + c;
  const ratio = b.textLen ? (e.textLen / b.textLen) : null;
  const flags = [];
  if (e.error) flags.push('EXT-ERR:' + e.error.slice(0, 30));
  if (b.error) flags.push('BASE-ERR');
  if (ratio !== null && ratio < 0.6) flags.push('TEXT-DROP');
  if (b.title && !e.title) flags.push('NO-TITLE');
  if ((e.imgs || 0) < (b.imgs || 0) * 0.5 && (b.imgs || 0) > 10) flags.push('IMG-DROP');
  if (e.pageErrors > (b.pageErrors || 0) + 3) flags.push('JS-ERRORS+' + (e.pageErrors - (b.pageErrors || 0)));
  if (e.overflowLocked && !b.overflowLocked) flags.push('SCROLL-LOCKED');
  if ((e.banners || []).length) flags.push('BANNER-VISIBLE');
  if (flags.some(f => !f.startsWith('BANNER') ) ) suspects.push(host);
  console.log(pad(host, 26), pad(`${b.requests ?? '-'}→${e.requests ?? '-'}`, 12), pad(e.blocked ?? '-', 8),
    pad(`${b.textLen ?? '-'}→${e.textLen ?? '-'} (${ratio === null ? '-' : ratio.toFixed(2)})`, 24),
    pad(`${(b.banners || []).length}→${(e.banners || []).length}`, 14), flags.join(' '));
}
console.log(`\nrequests: base ${totBase} → ext ${totExt} (${(100 * (1 - totExt / totBase)).toFixed(1)}% fewer), explicitly blocked: ${totBlocked}`);
console.log('top blocked hosts:', Object.entries(topHosts).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([h, c]) => `${h}(${c})`).join(' '));
console.log('\nsuspects (possible breakage):', suspects.join(', ') || 'none');
console.log('\nparasite log lines seen:');
for (const e of ext) for (const l of e.logs || []) if (/Rejected|cookie/i.test(l)) console.log(' ', new URL(e.url).hostname, '|', l);
