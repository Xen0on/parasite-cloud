/**
 * What the background restores when the service worker / browser restarts.
 * Run: node test-background-restart.js
 */
const { makeEnv } = require('./test-env.js');

let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`}`);
};

(async () => {
  // 1. a "pause for 1 h" that ended while the browser was closed -> protection must come back
  let env = makeEnv({ protectionEnabled: false, resumeAt: Date.now() - 5000 });
  let r = await env.call({ action: 'get_protection_state' });
  eq('expired pause timer: protection resumes on startup', [r.enabled, r.resumeAt], [true, 0]);
  eq('expired pause timer: rulesets + scripts are on, storage cleaned',
    [env.enabledRulesets.size >= 4, env.registered.length, env.store.local.protectionEnabled, env.store.local.resumeAt], [true, 2, true, undefined]);

  // 2. a timer that is still running -> stays paused, alarm is re-armed (alarms may be lost across restarts)
  const later = Date.now() + 20 * 60000;
  env = makeEnv({ protectionEnabled: false, resumeAt: later });
  r = await env.call({ action: 'get_protection_state' });
  eq('running pause timer: still paused after restart', [r.enabled, r.resumeAt], [false, later]);
  eq('running pause timer: alarm re-created for the same moment', env.alarms.pc_resume && env.alarms.pc_resume.when, later);
  eq('running pause timer: nothing enabled', [env.enabledRulesets.size, env.registered.length], [0, 0]);

  // 3. a manual (untimed) pause survives a restart
  env = makeEnv({ protectionEnabled: false });
  r = await env.call({ action: 'get_protection_state' });
  eq('manual pause survives restart', [r.enabled, r.resumeAt, env.enabledRulesets.size], [false, 0, 0]);

  // 4. list choices and the user's hidden elements survive a restart; junk in storage is ignored
  env = makeEnv({
    disabledRulesets: ['hosts', 'blocker_rules', 'does-not-exist'],
    userRules: { 'shop.example.com': ['#promo-box', 'a{b:c}'] },
    siteWhitelist: ['trusted.example.com']
  });
  await env.call({ action: 'get_protection_state' });
  eq('disabled list stays off, core rules + unknown ids ignored', [...env.enabledRulesets].sort(), ['annoyances', 'blocker_rules', 'easylist', 'easyprivacy', 'malware']);
  r = await env.call({ action: 'get_rulesets' });
  eq('get_rulesets reflects the restored choice', r.rulesets.filter(x => !x.enabled).map(x => x.id), ['hosts']);
  r = await env.call({ action: 'get_user_rules', domain: 'shop.example.com' });
  eq('hidden elements are restored', r.rules.map(x => x.selector).includes('#promo-box'), true);
  await env.call({ action: 'get_page_context', hostname: 'shop.example.com' }, { id: 'test-ext', tab: { id: 1 }, frameId: 0 });
  const css = env.cssCalls[env.cssCalls.length - 1].css;
  eq('an unsafe selector in storage is never injected', [css.includes('#promo-box{display:none!important}'), css.includes('a{b:c}')], [true, false]);
  eq('whitelist restored: scripts excluded + DNR rules present',
    [env.registered.every(x => x.excludeMatches.includes('*://*.trusted.example.com/*')), env.dynamicRules.length], [true, 2]);

  // 5. fingerprint-guard choices survive a restart; stale auto entries expire; junk is ignored
  const day = 24 * 3600 * 1000;
  env = makeEnv({ fpChoice: { 'forced-on.example': true, 'forced-off.example': false, 'bad!!': true, 'str.example': 'yes' },
                  fpAuto: { 'fresh-auto.example': Date.now() - 2 * day, 'stale-auto.example': Date.now() - 40 * day, 'junk.example': 'x' } });
  await env.call({ action: 'get_protection_state' });
  const st = async (d) => (await env.call({ action: 'get_site_status', domain: d })).fp;
  eq('restored: user choices', [await st('forced-on.example'), await st('forced-off.example')], [{ on: true, reason: 'user' }, { on: false, reason: 'user' }]);
  eq('restored: a recent automatic switch-off is kept', await st('fresh-auto.example'), { on: false, reason: 'auto' });
  eq('restored: an automatic switch-off older than 30 days expires (the guard is retried)', await st('stale-auto.example'), { on: true, reason: null });
  eq('restored: junk entries are ignored', [await st('str.example'), await st('junk.example')], [{ on: true, reason: null }, { on: true, reason: null }]);
  const fpPatterns = env.registered.find(x => x.id === 'pc-fingerprint-guard').excludeMatches;
  eq('restored: guard scripts exclude exactly the right sites', [fpPatterns.includes('*://*.forced-off.example/*'), fpPatterns.includes('*://*.fresh-auto.example/*'), fpPatterns.includes('*://*.stale-auto.example/*'), fpPatterns.length], [true, true, false, 2]);

  // 6. update from a version that registered a script we no longer ship: the leftover registration is removed
  env = makeEnv();
  env.registered.push({ id: 'pc-popup-blocker', matches: ['<all_urls>'], js: ['popup-blocker.js'], world: 'MAIN', runAt: 'document_start', allFrames: true });
  await env.call({ action: 'get_protection_state' });
  eq('update: a script registered by an older version (popup blocker) is unregistered', env.registered.map(x => x.id).sort(), ['pc-cosmetic-generic', 'pc-fingerprint-guard']);

  // 7. developer mode (unpacked): Chrome reports blocks from a private window without their tab (tabId -1)
  env = makeEnv({}, { debugApi: true });
  await env.call({ action: 'get_protection_state' });
  const meta = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'rule-meta.json'), 'utf8'));
  const anyRule = Number(Object.keys(meta)[0]);
  const hit = (tabId, initiator) => Promise.all(env.listeners.matched.map(fn => fn({ rule: { rulesetId: 'blocker_rules', ruleId: anyRule }, request: { tabId, url: 'https://ad.doubleclick.net/x.js', initiator } })));
  await hit(-1, 'https://worker-site.example');
  env.incognitoIds.add(70);
  env.listeners.created.forEach(fn => fn({ id: 70, incognito: true }));
  await hit(-1, 'https://private-site.example');
  await hit(71, 'https://normal-site.example');
  await new Promise(res => setTimeout(res, 2300));
  const savedSites = Object.keys((env.store.local.parasiteStats || {}).perSite || {}).sort();
  eq('developer mode: a block without a tab while a private tab is open is not saved; others are', savedSites, ['normal-site.example', 'worker-site.example']);
  eq('developer mode: the private site is still counted for the panel', (await env.call({ action: 'get_site_status', domain: 'private-site.example' })).siteStats.total, 1);

  console.log(fail ? `\n${fail} FAILED` : '\nALL OK');
  process.exit(fail ? 1 : 0);
})();
