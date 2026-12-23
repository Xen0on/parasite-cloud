// Step 2: ask Chrome's real DNR engine (testMatchOutcome, unpacked extensions only) about our test URLs,
// and sample thousands of rules to check that every rule really matches what it claims to.
const fs = require('fs');
const { launch, sleep, EXT } = require('./common');

const src = fs.readFileSync(EXT + '/test/test-rules.js', 'utf8');
const { BLOCK, ALLOW, REDIRECT } = new Function(src.slice(src.indexOf('const BLOCK'), src.indexOf('let fail')) + '; return { BLOCK, ALLOW, REDIRECT };')();
const manifest = JSON.parse(fs.readFileSync(EXT + '/manifest.json', 'utf8'));

// rulesetId -> id -> rule  (to turn "matched rule id" into an action)
const rulesets = {};
for (const rs of manifest.declarative_net_request.rule_resources) {
  rulesets[rs.id] = new Map(JSON.parse(fs.readFileSync(EXT + '/' + rs.path, 'utf8')).map(r => [r.id, r]));
}
const actionOf = (matched) => {
  if (!matched || matched.length === 0) return 'allow(no rule)';
  const kinds = matched.map(m => (rulesets[m.rulesetId] && rulesets[m.rulesetId].get(m.ruleId) || { action: { type: '?' } }).action.type);
  if (kinds.includes('allow')) return 'allow';
  if (kinds.includes('block')) return 'block';
  if (kinds.includes('redirect')) return 'redirect';
  return kinds.join('+');
};

(async () => {
  const { browser, sw } = await launch();
  await sleep(2500);

  async function outcome(url, type, initiator) {
    return sw.evaluate(async (url, type, initiator) => {
      try {
        const r = await chrome.declarativeNetRequest.testMatchOutcome({ url, type, ...(initiator ? { initiator: new URL(initiator).origin } : {}) });   // no initiator: a typed address / page load
        return r.matchedRules;
      } catch (e) { return 'ERR ' + e.message; }
    }, url, type, initiator);
  }

  let fail = 0;
  async function check(list, expectKind, label) {
    let ok = 0;
    for (const [url, type, ini] of list) {
      const m = await outcome(url, type, ini);
      if (typeof m === 'string') { console.log('ERROR', m, url); fail++; continue; }
      const got = actionOf(m).replace('allow(no rule)', 'allow');
      if (got === expectKind) ok++;
      else { fail++; console.log(`FAIL want ${expectKind} got ${got}  ${type}  ${url}  [${m.map(x => x.rulesetId + '#' + x.ruleId).join(',')}]`); }
    }
    console.log(`${label}: ${ok}/${list.length} agree with real Chrome`);
  }
  await check(BLOCK, 'block', 'must-block ');
  await check(ALLOW, 'allow', 'must-allow ');
  await check(REDIRECT, 'redirect', 'must-redirect');
  // CERT Polska warning list (in the malware ruleset): the page itself is blocked, also when typed into the address bar
  const certRule = [...rulesets.malware.values()].find(r => r.condition.requestDomains && r.condition.resourceTypes.includes('main_frame'));
  await check(certRule ? [0, 300, 900].map(i => ['https://' + certRule.condition.requestDomains[i] + '/logowanie', 'main_frame', '']) : [['https://cert-rule-missing.example/', 'main_frame', '']], 'block', 'cert-pages ');

  // ---- sampled rules: construct a URL each rule should match and ask Chrome ----
  const rnd = (() => { let s = 12345; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; })();
  const samples = [];
  for (const [id, map] of Object.entries(rulesets)) {
    const rules = [...map.values()].filter(r => r.action.type === 'block' && !r.condition.initiatorDomains && !r.condition.excludedInitiatorDomains && !r.condition.regexFilter);
    for (let i = 0; i < 400; i++) {
      const r = rules[(rnd() * rules.length) | 0];
      const c = r.condition;
      const type = c.resourceTypes.includes('script') ? 'script' : c.resourceTypes[0];
      let url;
      if (c.requestDomains) {
        url = 'https://' + c.requestDomains[(rnd() * c.requestDomains.length) | 0] + '/lib/x.js';
      } else if (c.urlFilter) {
        let f = c.urlFilter;
        const host = f.startsWith('||');
        f = f.replace(/^\|\|?/, '').replace(/\|$/, '').replace(/\*/g, 'q').replace(/\^/g, '/');
        url = host ? 'https://' + f : 'https://cdn.example-site.net/' + f.replace(/^\//, '');
      }
      try { new URL(url); } catch (e) { continue; }
      const third = c.domainType === 'firstParty' ? new URL(url).origin + '/' : 'https://unrelated-site-for-test.org/';
      samples.push({ id, ruleId: r.id, url, type, ini: third });
    }
  }
  let blocked = 0, notBlocked = [];
  for (const s of samples) {
    const m = await outcome(s.url, s.type, s.ini);
    const got = typeof m === 'string' ? m : actionOf(m);
    if (got === 'block' || got === 'redirect') blocked++;
    else if (notBlocked.length < 12) notBlocked.push(`${s.id}#${s.ruleId} ${s.type} ${s.url} -> ${got}`);
  }
  console.log(`sampled rules: ${blocked}/${samples.length} constructed URLs blocked by real Chrome (${(100 * blocked / samples.length).toFixed(1)}%)`);
  if (notBlocked.length) console.log('not blocked (exceptions / never-block / allow rules expected for some):\n  ' + notBlocked.join('\n  '));

  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAILED:', e); process.exit(1); });
