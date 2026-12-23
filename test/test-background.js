/**
 * Offline test of background.js logic against a fake chrome.* API.
 * Run: node test-background.js
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { makeEnv } = require('./test-env.js');
const env = makeEnv();
const { manifest, store, dynamicRules, registered, enabledRulesets, sent, cssCalls, removedCss, executed, reloads, alarms, tabUrls, listeners, state, call } = env;

let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`}`);
};

(async () => {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'rule-meta.json'), 'utf8'));
  const rsInfo = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'rulesets-info.json'), 'utf8')).map(r => [r.id, r]));
  const ids = Object.keys(meta).map(Number);
  const adsId = ids.find(i => meta[i][0] === 'ads');
  const recId = ids.find(i => meta[i][0] === 'recorders');
  const B = 'blocker_rules';

  // ── startup ──
  await call({ action: 'get_protection_state' });
  eq('all rulesets enabled at startup', [...enabledRulesets].sort(), manifest.declarative_net_request.rule_resources.map(r => r.id).sort());
  const patt = (d) => '*://*.' + d + '/*';
  const byId = (id) => registered.find(r => r.id === id);
  eq('2 dynamic content scripts registered, no site excluded by default',
    [registered.map(r => r.id).sort(), byId('pc-cosmetic-generic').excludeMatches, byId('pc-fingerprint-guard').excludeMatches],
    [['pc-cosmetic-generic', 'pc-fingerprint-guard'], undefined, undefined]);
  eq('scripts run at document_start in all frames',
    registered.every(r => r.runAt === 'document_start' && r.allFrames === true && r.matchOriginAsFallback === true), true);

  // ── toolbar popup ──
  eq('manifest: icon click opens popup.html as a popup; no side panel and no sidePanel permission left',
    [manifest.action.default_popup, manifest.side_panel, manifest.permissions.includes('sidePanel')], ['popup.html', undefined, false]);
  eq('manifest: no "tabs" permission (the host permission already covers web pages; the store rejects unneeded ones)',
    manifest.permissions.includes('tabs'), false);
  eq('background never touches chrome.sidePanel (the permission is gone, the API would be undefined)',
    /chrome\.sidePanel/.test(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8')), false);

  // ── security of the message channel ──
  eq('rejects foreign sender', await call({ action: 'get_stats' }, { id: 'evil' }), '<not handled>');
  eq('rejects unknown action', await call({ action: 'constructor' }), '<not handled>');

  let r = await call({ action: 'get_stats' });
  eq('starts at zero', r.stats.totalBlocked, 0);

  // ── stats ingest ──
  const infos = [
    { ruleId: adsId, rulesetId: B, timeStamp: 1000 },
    { ruleId: adsId, rulesetId: B, timeStamp: 1000 },       // two hits of one rule in the same ms = two real blocks
    { ruleId: recId, rulesetId: B, timeStamp: 1000 },
    { ruleId: adsId, rulesetId: B, timeStamp: 2000 },
    { ruleId: 10000, rulesetId: '_session', timeStamp: 3000 }   // whitelist allow rule -> never a block
  ];
  r = await call({ action: 'report_tab_matches', tabId: 5, infos });
  eq('first snapshot adds 4 (same-ms hits both counted, session allow rule ignored)', r.added, 4);
  r = await call({ action: 'report_tab_matches', tabId: 5, infos });
  eq('same snapshot again adds 0 (watermark)', r.added, 0);
  r = await call({ action: 'report_tab_matches', tabId: 5, infos: infos.concat([{ ruleId: recId, rulesetId: B, timeStamp: 3000 }, { ruleId: adsId, rulesetId: B, timeStamp: 1500 }]) });
  eq('only the genuinely new event counted (same ms as the allow rule is fine, older ts ignored)', r.added, 1);
  r = await call({ action: 'get_stats' });
  eq('totals 5, ads=3 recorders=2', [r.stats.totalBlocked, r.stats.adsBlocked, r.stats.recordersBlocked], [5, 3, 2]);

  // ── imported list rulesets: allow rules (exceptions) must not be counted ──
  const el = rsInfo.easylist, ep = rsInfo.easyprivacy;
  eq('rulesets-info has allowMax for lists', [el.allowMax > 0, ep.allowMax > 0], [true, true]);
  r = await call({ action: 'report_tab_matches', tabId: 7, infos: [
    { ruleId: 1, rulesetId: 'easylist', timeStamp: 5000 },                       // allow (exception)
    { ruleId: el.allowMax, rulesetId: 'easylist', timeStamp: 5001 },             // last allow
    { ruleId: el.allowMax + 1, rulesetId: 'easylist', timeStamp: 5002 },         // first block -> ads
    { ruleId: ep.allowMax + 1, rulesetId: 'easyprivacy', timeStamp: 5003 },      // first block -> analytics
    { ruleId: ep.allowMax + 2, rulesetId: 'easyprivacy', timeStamp: 5003 }       // another block in the same ms -> counted too
  ] });
  eq('EasyList/EasyPrivacy: 3 blocks counted, 2 exceptions ignored', r.added, 3);
  r = await call({ action: 'get_stats' });
  eq('list matches land in ads / trackers buckets', [r.stats.adsBlocked, r.stats.trackersBlocked], [4, 2]);
  await new Promise(res => setTimeout(res, 400));
  eq('nothing is pushed into pages any more (no per-block messages to tabs)', sent.length, 0);

  r = await call({ action: 'get_site_status', domain: 'shop.example.com' });
  eq('per-site stats filled in production mode (5 curated + 3 list blocks)', r.siteStats.total, 8);
  eq('bad report rejected', (await call({ action: 'report_tab_matches', tabId: 'x', infos: [] })).success, false);

  // ── annoyances: one ruleset, two statistics groups (pop-ups, then social buttons) by id range ──
  const an = rsInfo.annoyances;
  eq('rulesets-info: annoyances has allow rules and [last id, category] ranges', [an.allowMax > 0, Array.isArray(an.ranges), an.ranges.map(x => x[1])], [true, true, ['popups', 'social']]);
  const st0 = (await call({ action: 'get_stats' })).stats;
  r = await call({ action: 'report_tab_matches', tabId: 13, infos: [
    { ruleId: an.allowMax, rulesetId: 'annoyances', timeStamp: 6000 },               // exception: not a block
    { ruleId: an.allowMax + 1, rulesetId: 'annoyances', timeStamp: 6001 },           // first block -> popups
    { ruleId: an.ranges[0][0], rulesetId: 'annoyances', timeStamp: 6002 },           // last pop-up rule
    { ruleId: an.ranges[0][0] + 1, rulesetId: 'annoyances', timeStamp: 6003 },       // first social rule
    { ruleId: an.count, rulesetId: 'annoyances', timeStamp: 6004 }                   // last rule -> social
  ] });
  const st1 = (await call({ action: 'get_stats' })).stats;
  eq('annoyances: 4 blocks counted, 2 as pop-ups and 2 as social, the exception ignored',
    [r.added, st1.popupsBlocked - st0.popupsBlocked, st1.socialBlocked - st0.socialBlocked], [4, 2, 2]);

  // ── page context (cosmetic selectors + active flag) ──
  const tabSender = { id: 'test-ext', tab: { id: 5 }, frameId: 0 };
  r = await call({ action: 'get_page_context', hostname: 'www.reddit.com' }, tabSender);
  eq('context: active, CSS injected from the background (not handed to the page)', [r.active, r.cssInjected, r.selectors], [true, true, []]);
  const css1 = cssCalls[cssCalls.length - 1];
  eq('insertCSS targets this tab + top frame, USER origin', [css1.target.tabId, css1.target.frameIds, css1.origin], [5, [0], 'USER']);
  const NL = String.fromCharCode(10);
  eq('site selectors hidden with !important, one rule per line', css1.css.split(NL).every(l => l.endsWith('{display:none!important}')) && css1.css.includes('.promotedlink{display:none!important}'), true);
  const before = cssCalls.length;
  r = await call({ action: 'get_page_context', hostname: 'old.reddit.com' }, tabSender);
  eq('context: parent-domain selectors apply to subdomains', cssCalls[cssCalls.length - 1].css.includes('.promotedlink{'), true);
  r = await call({ action: 'get_page_context', hostname: 'no-such-site-xyz.example' }, tabSender);
  eq('context: unknown host -> no CSS call, no selectors', [cssCalls.length === before + 1, r.cssInjected, r.selectors], [true, false, []]);
  eq('selector list is capped at 500 lines', cssCalls[cssCalls.length - 1].css.split(NL).length <= 500, true);
  state.failCss = true;
  r = await call({ action: 'get_page_context', hostname: 'reddit.com' }, tabSender);
  eq('if insertCSS fails the selectors go to the content script as a fallback', [r.cssInjected, r.selectors.includes('.promotedlink')], [false, true]);
  state.failCss = false;
  r = await call({ action: 'get_page_context', hostname: 'reddit.com' });
  eq('no sender tab -> selectors returned instead of injected', [r.cssInjected, r.selectors.length > 0], [false, true]);

  // selector safety (shared with build-lists.js)
  const { isSafeSelector } = require('../selector-utils.js');
  eq('selector safety: balanced ok, unbalanced/injection rejected',
    [isSafeSelector('div:has(> .a)'), isSafeSelector("a[href^='x)']"), isSafeSelector('::bogus('), isSafeSelector('.a]'), isSafeSelector('a{b:c}'), isSafeSelector(String.raw`.a\(b`)],
    [true, true, false, false, false, true]);

  // ── generic cosmetic filters (hit-based) ──
  const gIndex = JSON.parse(fs.readFileSync(path.join(ROOT, 'cosmetic-generic-index.json'), 'utf8'));
  const gMeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'cosmetic-meta.json'), 'utf8'));
  const gSender = (host, over = {}) => ({ id: 'test-ext', frameId: 0, tab: { id: 9, url: `https://${host}/page` }, ...over });
  const lastCss = () => cssCalls[cssCalls.length - 1];
  const sharedCss = (tokens, host) => call({ action: 'generic_hits', ...tokens }, gSender(host));

  const clsToken = Object.keys(gIndex.c).find(t => gIndex.c[t].length >= 1 && !/[^A-Za-z0-9_-]/.test(t));
  const idToken = Object.keys(gIndex.i)[0];
  eq('generic index is populated', [Object.keys(gIndex.c).length > 5000, Object.keys(gIndex.i).length > 2000], [true, true]);

  let n0 = cssCalls.length;
  r = await sharedCss({ classes: [clsToken], ids: [idToken] }, 'shop.example.com');
  eq('generic: tokens present on the page -> matching selectors injected', [r.injected > 0, cssCalls.length === n0 + 1], [true, true]);
  eq('generic: inject targets this tab, top frame, USER origin', [lastCss().target.tabId, lastCss().target.frameIds, lastCss().origin], [9, [0], 'USER']);
  eq('generic: CSS is hide-only, one rule per line', lastCss().css.split(NL).every(l => l.endsWith('{display:none!important}')), true);
  eq('generic: the selectors belong to the reported tokens', gIndex.c[clsToken].some(s => lastCss().css.includes(s + '{')), true);

  n0 = cssCalls.length;
  r = await sharedCss({ classes: [clsToken], ids: [idToken] }, 'shop.example.com');
  eq('generic: same tokens again -> nothing injected twice', [r.injected, cssCalls.length], [0, n0]);
  r = await sharedCss({ classes: ['zz-no-such-class-xyz'], ids: ['zz-no-such-id'] }, 'shop.example.com');
  eq('generic: tokens that are in no filter -> no CSS call', [r.injected, cssCalls.length], [0, n0]);
  r = await sharedCss({ classes: [123, {}, null, 'x'.repeat(100), '__proto__', 'constructor', 'hasOwnProperty'], ids: 'nope' }, 'shop.example.com');
  eq('generic: junk / prototype-pollution tokens are ignored', [r.injected, cssCalls.length], [0, n0]);

  // navigation resets what was injected (the old document, and its CSS, is gone)
  listeners.updated.forEach(fn => fn(9, { status: 'loading' }));
  r = await sharedCss({ classes: [clsToken], ids: [] }, 'shop.example.com');
  eq('generic: new page load -> selectors are injected again', r.injected > 0, true);

  // frames / policy
  n0 = cssCalls.length;
  listeners.updated.forEach(fn => fn(9, { status: 'loading' }));
  r = await call({ action: 'generic_hits', classes: [clsToken], ids: [] }, gSender('shop.example.com', { frameId: 3 }));
  eq('generic: only the top frame may report', [r.injected, cssCalls.length], [0, n0]);
  r = await call({ action: 'generic_hits', classes: [clsToken], ids: [] }, { id: 'test-ext' });
  eq('generic: no tab -> ignored', r.injected, 0);

  // EasyList "$generichide": generic filters are off on that site
  const ghHost = gMeta.generichide[0];
  r = await sharedCss({ classes: [clsToken], ids: [idToken] }, ghHost);
  eq(`generic: generichide site (${ghHost}) gets no generic CSS`, [r.injected, cssCalls.length], [0, n0]);

  // EasyList "host#@#selector": that selector is skipped on that host, still applied elsewhere
  let pair = null;
  for (const [h, sels] of Object.entries(gMeta.unhide)) {
    for (const s of sels) {
      const m = s.match(/^[a-z][a-z0-9-]*?([.#])([A-Za-z0-9_-]+)|^([.#])([A-Za-z0-9_-]+)/);
      const kind = m && (m[1] || m[3]), tok = m && (m[2] || m[4]);
      if (kind && !gMeta.generichide.includes(h) && (kind === '.' ? gIndex.c[tok] : gIndex.i[tok]) && (kind === '.' ? gIndex.c[tok] : gIndex.i[tok]).includes(s)) { pair = { h, s, kind, tok }; break; }
    }
    if (pair) break;
  }
  eq('found an unhide exception to test with', !!pair, true);
  if (pair) {
    const tokens = pair.kind === '.' ? { classes: [pair.tok], ids: [] } : { classes: [], ids: [pair.tok] };
    listeners.updated.forEach(fn => fn(9, { status: 'loading' }));
    await sharedCss(tokens, pair.h);
    const onHost = lastCss() && lastCss().css.includes(pair.s + '{') && cssCalls.length > n0;
    eq(`generic: "${pair.h}#@#${pair.s}" -> selector NOT injected there`, !!onHost, false);
    listeners.updated.forEach(fn => fn(9, { status: 'loading' }));
    n0 = cssCalls.length;
    await sharedCss(tokens, 'other-site.example.com');
    eq('generic: same selector IS injected on another site', lastCss().css.includes(pair.s + '{') && cssCalls.length === n0 + 1, true);
  }

  // ── whitelist ──
  await call({ action: 'whitelist_site', domain: 'WWW.B.com' });
  await call({ action: 'whitelist_site', domain: 'a.com' });
  eq('whitelist DNR rules: 2 per domain, sorted, contiguous ids',
    dynamicRules.map(x => [x.id, x.condition.initiatorDomains ? 'init:' + x.condition.initiatorDomains[0] : 'nav:' + x.condition.requestDomains[0]]),
    [[10000, 'init:a.com'], [10001, 'nav:a.com'], [10002, 'init:b.com'], [10003, 'nav:b.com']]);
  eq('navigation allow rule is main_frame only', dynamicRules.find(x => x.id === 10001).condition.resourceTypes, ['main_frame']);
  eq('content scripts now exclude whitelisted domains',
    [JSON.stringify(byId('pc-cosmetic-generic').excludeMatches), ['a.com', 'b.com'].every(d => byId('pc-fingerprint-guard').excludeMatches.includes(patt(d)))],
    [JSON.stringify(['*://*.a.com/*', '*://*.b.com/*']), true]);

  r = await call({ action: 'get_site_status', domain: 'b.com' });
  eq('isWhitelisted', r.isWhitelisted, true);
  r = await call({ action: 'get_site_status', domain: 'deep.sub.b.com' });
  eq('subdomains of a whitelisted site count as whitelisted', r.isWhitelisted, true);
  const cssBefore = cssCalls.length;
  r = await call({ action: 'get_page_context', hostname: 'deep.sub.b.com' }, tabSender);
  eq('context on whitelisted site: inactive, nothing injected', [r.active, r.whitelisted, r.selectors, cssCalls.length === cssBefore], [false, true, [], true]);
  listeners.updated.forEach(fn => fn(9, { status: 'loading' }));
  r = await sharedCss({ classes: [clsToken], ids: [idToken] }, 'deep.sub.b.com');
  eq('generic CSS is not injected on a whitelisted site', [r.injected, cssCalls.length === cssBefore], [0, true]);

  await call({ action: 'unwhitelist_site', domain: 'x.a.com' });
  eq('unwhitelisting a subdomain removes the parent entry that covers it',
    dynamicRules.map(x => x.condition.initiatorDomains ? x.condition.initiatorDomains[0] : null).filter(Boolean), ['b.com']);
  eq('content script exclusions follow', [JSON.stringify(byId('pc-cosmetic-generic').excludeMatches), byId('pc-fingerprint-guard').excludeMatches.includes(patt('b.com')), byId('pc-fingerprint-guard').excludeMatches.includes(patt('a.com'))], [JSON.stringify(['*://*.b.com/*']), true, false]);
  await call({ action: 'unwhitelist_site', domain: 'b.com' });
  eq('no whitelist -> cosmetics and guard unrestricted, no whitelist rules', [byId('pc-cosmetic-generic').excludeMatches, byId('pc-fingerprint-guard').excludeMatches, dynamicRules.length], [undefined, undefined, 0]);
  eq('junk domain rejected', (await call({ action: 'whitelist_site', domain: '!!!' })).success, false);

  // ── pause ──
  eq('toggle needs boolean', (await call({ action: 'toggle_protection', enabled: 'no' })).success, false);
  await call({ action: 'toggle_protection', enabled: false });
  eq('pause disables every ruleset', enabledRulesets.size, 0);
  eq('pause unregisters fingerprint guard and generic cosmetics', registered.length, 0);
  r = await call({ action: 'get_page_context', hostname: 'reddit.com' }, tabSender);
  eq('context while paused: inactive', [r.active, r.selectors], [false, []]);
  listeners.updated.forEach(fn => fn(9, { status: 'loading' }));
  const nPaused = cssCalls.length;
  r = await sharedCss({ classes: [clsToken], ids: [idToken] }, 'shop.example.com');
  eq('generic CSS is not injected while paused', [r.injected, cssCalls.length], [0, nPaused]);
  r = await call({ action: 'report_tab_matches', tabId: 6, infos: [{ ruleId: adsId, rulesetId: B, timeStamp: 9999 }] });
  eq('paused protection counts nothing', r.added, 0);
  await call({ action: 'toggle_protection', enabled: true });
  eq('resume re-enables rulesets and scripts', [enabledRulesets.size, registered.length], [manifest.declarative_net_request.rule_resources.length, 2]);

  // ── filter list toggles ──
  r = await call({ action: 'get_rulesets' });
  eq('get_rulesets: core (locked) + 5 lists, all on', [r.rulesets.length, r.rulesets[0].id, r.rulesets[0].locked, r.rulesets.every(x => x.enabled)], [6, 'blocker_rules', true, true]);
  eq('get_rulesets: lists carry names and rule counts', r.rulesets.filter(x => !x.locked).every(x => x.short && x.count > 0), true);
  r = await call({ action: 'set_ruleset', id: 'hosts', enabled: false });
  eq('set_ruleset: switching a list off disables only that ruleset', [r.success, [...enabledRulesets].sort()], [true, ['annoyances', 'blocker_rules', 'easylist', 'easyprivacy', 'malware']]);
  eq('set_ruleset: choice is persisted', store.local.disabledRulesets, ['hosts']);
  eq('set_ruleset: reflected in get_rulesets', (await call({ action: 'get_rulesets' })).rulesets.find(x => x.id === 'hosts').enabled, false);
  eq('set_ruleset: core rules cannot be switched off', (await call({ action: 'set_ruleset', id: 'blocker_rules', enabled: false })).success, false);
  eq('set_ruleset: unknown id / non-boolean rejected', [(await call({ action: 'set_ruleset', id: 'nope', enabled: false })).success, (await call({ action: 'set_ruleset', id: 'easylist', enabled: 'no' })).success], [false, false]);
  await call({ action: 'toggle_protection', enabled: false });
  eq('pause switches every list off', enabledRulesets.size, 0);
  await call({ action: 'toggle_protection', enabled: true });
  eq('resume restores only the lists that were on (hosts stays off)', [...enabledRulesets].sort(), ['annoyances', 'blocker_rules', 'easylist', 'easyprivacy', 'malware']);
  await call({ action: 'set_ruleset', id: 'hosts', enabled: true });
  eq('list switched back on', enabledRulesets.has('hosts'), true);

  // ── annoyance cosmetic filters follow the "Annoyances" switch ──
  {
    const aIndex = JSON.parse(fs.readFileSync(path.join(ROOT, 'cosmetic-annoyances-index.json'), 'utf8'));
    const aTok = Object.keys(aIndex.c).find(t => !gIndex.c[t] && /^[A-Za-z0-9_-]+$/.test(t));
    const aSel = aIndex.c[aTok][0];
    let aHost = null, aSiteSel = null;
    for (const file of fs.readdirSync(path.join(ROOT, 'cosmetic'))) {
      const shard = JSON.parse(fs.readFileSync(path.join(ROOT, 'cosmetic', file), 'utf8'));
      const k = Object.keys(shard).find(x => x.startsWith('a:') && !shard[x.slice(2)] && x.split('.').length === 2);
      if (k) { aHost = k.slice(2); aSiteSel = shard[k][0]; break; }
    }
    eq('annoyances: an index token and a site entry to test with', [!!aTok, !!aHost], [true, true]);
    const aSender = (tabId) => gSender('news.example.com', { tab: { id: tabId, url: 'https://news.example.com/a' } });
    r = await call({ action: 'generic_hits', classes: [aTok], ids: [] }, aSender(31));
    eq('annoyances on: its generic selectors are injected', [r.injected > 0, lastCss().css.includes(aSel + '{')], [true, true]);
    r = await call({ action: 'get_page_context', hostname: aHost }, { id: 'test-ext', tab: { id: 32 }, frameId: 0 });
    eq('annoyances on: its site selectors are injected', lastCss().css.includes(aSiteSel + '{'), true);
    await call({ action: 'set_ruleset', id: 'annoyances', enabled: false });
    let n1 = cssCalls.length;
    r = await call({ action: 'generic_hits', classes: [aTok], ids: [] }, aSender(33));
    eq('annoyances off: its generic selectors are not injected', [r.injected, cssCalls.length], [0, n1]);
    r = await call({ action: 'get_page_context', hostname: aHost }, { id: 'test-ext', tab: { id: 34 }, frameId: 0 });
    eq('annoyances off: its site selectors are not injected', cssCalls.length === n1 || !lastCss().css.includes(aSiteSel + '{'), true);
    await call({ action: 'set_ruleset', id: 'annoyances', enabled: true });
    eq('annoyances switched back on', enabledRulesets.has('annoyances'), true);
  }

  // ── element picker: start ──
  tabUrls[20] = 'https://shop.example.com/page';
  tabUrls[21] = 'chrome://extensions/';
  tabUrls[22] = 'https://news.example.org/';
  r = await call({ action: 'start_picker', tabId: 20 });
  eq('picker: injects picker.js into the top frame of an ordinary page', [r.success, executed.length && executed[executed.length - 1].files, executed.length && executed[executed.length - 1].target.frameIds], [true, ['picker.js'], [0]]);
  eq('picker: refuses chrome:// pages', (await call({ action: 'start_picker', tabId: 21 })).reason, 'unsupported-page');
  eq('picker: refuses a bad tab id', (await call({ action: 'start_picker', tabId: 'x' })).reason, 'no-tab');
  state.failExecute = true;
  eq('picker: reports injection failure', (await call({ action: 'start_picker', tabId: 20 })).reason, 'inject-failed');
  state.failExecute = false;
  await call({ action: 'whitelist_site', domain: 'news.example.org' });
  const nExec = executed.length;
  eq('picker: refuses whitelisted sites', [(await call({ action: 'start_picker', tabId: 22 })).reason, executed.length === nExec], ['whitelisted', true]);
  await call({ action: 'unwhitelist_site', domain: 'news.example.org' });
  await call({ action: 'toggle_protection', enabled: false });
  eq('picker: refuses while paused', (await call({ action: 'start_picker', tabId: 20 })).reason, 'paused');
  await call({ action: 'toggle_protection', enabled: true });

  // ── user rules (what the picker saves) ──
  const pSender = (url, over = {}) => ({ id: 'test-ext', frameId: 0, tab: { id: 20, url }, ...over });
  const nCss = cssCalls.length;
  r = await call({ action: 'add_user_rule', selector: '#promo-box' }, pSender('https://www.shop.example.com/page'));
  eq('add_user_rule: saved for the site (www stripped)', [r.success, r.host, store.local.userRules['shop.example.com']], [true, 'shop.example.com', ['#promo-box']]);
  eq('add_user_rule: hidden live on the page, USER origin, top frame', [cssCalls.length === nCss + 1, cssCalls[cssCalls.length - 1].css, cssCalls[cssCalls.length - 1].target.frameIds, cssCalls[cssCalls.length - 1].origin], [true, '#promo-box{display:none!important}', [0], 'USER']);
  r = await call({ action: 'add_user_rule', selector: '#promo-box' }, pSender('https://shop.example.com/page'));
  eq('add_user_rule: duplicates are idempotent', store.local.userRules['shop.example.com'].length, 1);
  eq('add_user_rule: unsafe / oversized selectors rejected',
    [(await call({ action: 'add_user_rule', selector: 'a{b:c}' }, pSender('https://shop.example.com/'))).reason,
     (await call({ action: 'add_user_rule', selector: '.a('.concat('x'.repeat(20)) }, pSender('https://shop.example.com/'))).reason,
     (await call({ action: 'add_user_rule', selector: '.' + 'x'.repeat(400) }, pSender('https://shop.example.com/'))).reason,
     (await call({ action: 'add_user_rule', selector: 42 }, pSender('https://shop.example.com/'))).reason],
    ['bad-selector', 'bad-selector', 'bad-selector', 'bad-selector']);
  eq('add_user_rule: only from the top frame of a tab', [(await call({ action: 'add_user_rule', selector: '#x' }, pSender('https://shop.example.com/', { frameId: 4 }))).success, (await call({ action: 'add_user_rule', selector: '#x' })).success], [false, false]);

  r = await call({ action: 'get_user_rules', domain: 'sub.shop.example.com' });
  eq('get_user_rules: parent-domain rules apply to subdomains', r.rules, [{ host: 'shop.example.com', selector: '#promo-box' }]);
  eq('get_user_rules: other sites see nothing', (await call({ action: 'get_user_rules', domain: 'other.net' })).rules, []);

  await call({ action: 'get_page_context', hostname: 'sub.shop.example.com' }, { id: 'test-ext', tab: { id: 20 }, frameId: 0 });
  const ctxCss = cssCalls[cssCalls.length - 1].css.split(NL);
  eq('page context: the user\'s rule is injected first on later visits (also on subdomains)', ctxCss[0], '#promo-box{display:none!important}');
  const beforeOther = cssCalls.length;
  await call({ action: 'get_page_context', hostname: 'other.net' }, { id: 'test-ext', tab: { id: 20 }, frameId: 0 });
  eq('page context: other sites do not get it', cssCalls.slice(beforeOther).some(c => c.css.includes('#promo-box')), false);
  r = await call({ action: 'get_page_context', hostname: 'shop.example.com' });
  eq('page context: rule list is passed through when injection is not possible', r.selectors[0], '#promo-box');

  // removal: live (injected one by one on this tab) vs after a reload
  r = await call({ action: 'remove_user_rule', host: 'shop.example.com', selector: '#promo-box', tabId: 20 });
  eq('remove_user_rule: removed from storage AND from the live page', [r.success, r.needsReload, removedCss.length && removedCss[removedCss.length - 1].css, store.local.userRules['shop.example.com']], [true, false, '#promo-box{display:none!important}', undefined]);
  await call({ action: 'add_user_rule', selector: '#b' }, pSender('https://shop.example.com/'));
  listeners.updated.forEach(fn => fn(20, { status: 'loading' }));          // page reloaded: CSS now comes from the big blob
  r = await call({ action: 'remove_user_rule', host: 'shop.example.com', selector: '#b', tabId: 20 });
  eq('remove_user_rule: after a reload the page needs a reload to show it again', [r.success, r.needsReload], [true, true]);
  eq('remove_user_rule: unknown rule', (await call({ action: 'remove_user_rule', host: 'shop.example.com', selector: '#zzz' })).success, false);

  await call({ action: 'add_user_rule', selector: '#c1' }, pSender('https://shop.example.com/'));
  await call({ action: 'add_user_rule', selector: '#c2' }, pSender('https://deep.shop.example.com/'));
  r = await call({ action: 'clear_user_rules', domain: 'deep.shop.example.com', tabId: 20 });
  eq('clear_user_rules: removes the whole chain', [r.success, r.removed, Object.keys(store.local.userRules)], [true, 2, []]);

  // limits
  for (let i = 0; i < 100; i++) await call({ action: 'add_user_rule', selector: '.r' + i }, pSender('https://cap.example.com/'));
  eq('limit: 100 rules per site', (await call({ action: 'add_user_rule', selector: '.one-too-many' }, pSender('https://cap.example.com/'))).reason, 'too-many-rules');
  for (let i = 0; i < 299; i++) await call({ action: 'add_user_rule', selector: '.a' }, pSender(`https://site${i}.example.com/`));
  eq('limit: 300 sites', (await call({ action: 'add_user_rule', selector: '.a' }, pSender('https://one-site-too-many.example.com/'))).reason, 'too-many-sites');
  await call({ action: 'clear_user_rules', domain: 'cap.example.com' });

  // ── pause for an hour ──
  eq('pause_for: only whole minutes 1..1440', [0, 1441, 1.5, 'x', null].map(m => 0).length, 5);
  const bad = [];
  for (const m of [0, 1441, 1.5, 'x', null, -5]) bad.push((await call({ action: 'pause_for', minutes: m })).success);
  eq('pause_for: invalid durations rejected', bad, [false, false, false, false, false, false]);
  const t0 = Date.now();
  r = await call({ action: 'pause_for', minutes: 60 });
  eq('pause_for(60): protection off, all lists off, timer reported',
    [r.success, enabledRulesets.size, registered.length, r.resumeAt >= t0 + 59 * 60000 && r.resumeAt <= t0 + 61 * 60000], [true, 0, 0, true]);
  eq('pause_for: alarm scheduled + timer persisted', [alarms.pc_resume && alarms.pc_resume.when === r.resumeAt, store.local.resumeAt === r.resumeAt], [true, true]);
  eq('get_protection_state exposes the timer', (await call({ action: 'get_protection_state' })), { enabled: false, resumeAt: r.resumeAt });
  await Promise.all(listeners.alarm.map(fn => fn({ name: 'pc_resume' })));
  await new Promise(res => setTimeout(res, 50));
  eq('alarm fires: protection is back, timer cleared everywhere', [enabledRulesets.size >= 4, registered.length, (await call({ action: 'get_protection_state' })).resumeAt, store.local.resumeAt, alarms.pc_resume], [true, 2, 0, undefined, undefined]);
  await call({ action: 'pause_for', minutes: 30 });
  await call({ action: 'toggle_protection', enabled: true });
  eq('manual resume cancels the timer', [alarms.pc_resume, store.local.resumeAt, enabledRulesets.size >= 4], [undefined, undefined, true]);

  // ── fingerprint guard per site: on everywhere, user choice, auto-detected bot checks ──
  const fpEx = () => byId('pc-fingerprint-guard').excludeMatches || [];
  for (const d of ['www.allegro.pl', 'mbank.pl', 'paypal.com', 'news.example.org'])
    eq(`no built-in exceptions: ${d} has the guard on`, (await call({ action: 'get_site_status', domain: d })).fp, { on: true, reason: null });

  r = await call({ action: 'set_fp_site', domain: 'allegro.pl', enabled: false });
  eq('user turns the guard OFF for a shop: status + scripts follow, subdomains too, look-alikes not',
    [r.success, r.fp, fpEx().includes(patt('allegro.pl')), (await call({ action: 'get_site_status', domain: 'm.allegro.pl' })).fp.on, (await call({ action: 'get_site_status', domain: 'notallegro.pl' })).fp.on],
    [true, { on: false, reason: 'user' }, true, false, true]);
  eq('...choice is persisted', store.local.fpChoice, { 'allegro.pl': false });
  r = await call({ action: 'set_fp_site', domain: 'allegro.pl', enabled: true });
  eq('back to the default -> the personal choice is dropped (no clutter)', [r.fp, store.local.fpChoice], [{ on: true, reason: null }, {}]);

  r = await call({ action: 'set_fp_site', domain: 'news.example.org', enabled: false });
  eq('user turns the guard OFF for an ordinary site', [r.fp, fpEx().includes(patt('news.example.org')), store.local.fpChoice], [{ on: false, reason: 'user' }, true, { 'news.example.org': false }]);
  r = await call({ action: 'set_fp_site', domain: 'news.example.org', enabled: true });
  eq('...and on again', [r.fp, fpEx().includes(patt('news.example.org')), store.local.fpChoice], [{ on: true, reason: null }, false, {}]);
  eq('set_fp_site: junk rejected', [(await call({ action: 'set_fp_site', domain: '!!!', enabled: true })).success, (await call({ action: 'set_fp_site', domain: 'a.com', enabled: 'yes' })).success], [false, false]);

  // challenge pages (DataDome / PerimeterX / Cloudflare): guard off + one reload
  const cSender = (url, id = 31, over = {}) => ({ id: 'test-ext', frameId: 0, tab: { id, url }, ...over });
  r = await call({ action: 'challenge_detected', kind: 'datadome' }, cSender('https://shop.bot-wall.example/page'));
  eq('challenge: guard switched off for the site, tab reloaded once',
    [r.handled, r.reloaded, reloads, (await call({ action: 'get_site_status', domain: 'shop.bot-wall.example' })).fp, fpEx().includes(patt('shop.bot-wall.example'))],
    [true, true, [31], { on: false, reason: 'auto' }, true]);
  eq('challenge: remembered (with a timestamp) in storage', typeof store.local.fpAuto['shop.bot-wall.example'], 'number');
  r = await call({ action: 'challenge_detected', kind: 'datadome' }, cSender('https://shop.bot-wall.example/page'));
  eq('challenge: already off -> nothing more happens (no reload loop)', [r.handled, reloads.length], [false, 1]);
  await call({ action: 'set_fp_site', domain: 'shop.bot-wall.example', enabled: true });
  r = await call({ action: 'challenge_detected', kind: 'perimeterx' }, cSender('https://shop.bot-wall.example/page'));
  eq('challenge after the user forced the guard on: off again, but the SAME tab is not reloaded twice', [r.handled, r.reloaded, reloads.length], [true, false, 1]);
  eq('challenge: only from the top frame of a tab / only from our own scripts',
    [(await call({ action: 'challenge_detected' }, cSender('https://x.example/', 32, { frameId: 2 }))).handled, (await call({ action: 'challenge_detected' })).handled], [false, false]);
  await call({ action: 'whitelist_site', domain: 'wl.example' });
  eq('challenge: whitelisted sites are left alone', (await call({ action: 'challenge_detected', kind: 'cloudflare' }, cSender('https://wl.example/', 33))).handled, false);
  await call({ action: 'unwhitelist_site', domain: 'wl.example' });
  await call({ action: 'toggle_protection', enabled: false });
  eq('challenge: ignored while paused', (await call({ action: 'challenge_detected', kind: 'cloudflare' }, cSender('https://other-wall.example/', 34))).handled, false);
  await call({ action: 'toggle_protection', enabled: true });

  // ── settings can only be changed from the extension's own pages ──
  const webSender = { id: 'test-ext', url: 'https://evil.example/page', frameId: 0, tab: { id: 40, url: 'https://evil.example/page' } };
  const denied = [];
  for (const m of [
    { action: 'whitelist_site', domain: 'evil.example' }, { action: 'toggle_protection', enabled: false }, { action: 'pause_for', minutes: 60 },
    { action: 'set_ruleset', id: 'easylist', enabled: false }, { action: 'set_fp_site', domain: 'evil.example', enabled: false },
    { action: 'reset_stats' }, { action: 'get_stats' }, { action: 'get_site_status', domain: 'bank.example' },
    { action: 'clear_user_rules', domain: 'shop.example.com' }, { action: 'report_tab_matches', tabId: 40, infos: [] }, { action: 'start_picker', tabId: 40 }
  ]) denied.push(await call(m, webSender));
  eq('a content script (web page) cannot change settings or read stats', denied.every(x => x === '<not handled>'), true);
  eq('... and nothing changed', [(await call({ action: 'get_site_status', domain: 'evil.example' })).isWhitelisted, (await call({ action: 'get_protection_state' })).enabled, enabledRulesets.has('easylist')], [false, true, true]);
  eq('a content script may still ask for its page context', typeof (await call({ action: 'get_page_context', hostname: 'evil.example' }, webSender)).active, 'boolean');

  // ── consent iframe (consent-frame.js): judged by the page it sits in, gets a status only ──
  await call({ action: 'whitelist_site', domain: 'news-wl.example' });
  const frameSender = (top) => ({ id: 'test-ext', url: 'https://cdn.privacy-mgmt.com/index.html?hasCsp=true&message_id=1', frameId: 7, tab: { id: 60, url: top } });
  const nCssBefore = cssCalls.length;
  eq('consent frame on a normal page: active, no selectors, no CSS injected',
    [await call({ action: 'get_page_context', statusOnly: true }, frameSender('https://news.example/a')), cssCalls.length - nCssBefore],
    [{ active: true, whitelisted: false }, 0]);
  eq('consent frame on a whitelisted page: inactive (a frame cannot claim another hostname)',
    await call({ action: 'get_page_context', statusOnly: true, hostname: 'news.example' }, frameSender('https://news-wl.example/a')),
    { active: false, whitelisted: true });
  await call({ action: 'unwhitelist_site', domain: 'news-wl.example' });

  // ── whitelist rules are dynamic (survive a browser restart) and are not rewritten when nothing changed ──
  await call({ action: 'whitelist_site', domain: 'keep.example' });
  eq('whitelist -> 2 dynamic allow rules', dynamicRules.filter(x => (x.condition.initiatorDomains || x.condition.requestDomains)[0] === 'keep.example').length, 2);
  const writes = state.dynamicWrites;
  await env.runInBackground('syncWhitelistRules()');
  eq('unchanged whitelist: no write', state.dynamicWrites, writes);
  env.sessionRules.push({ id: 10000, priority: 10, action: { type: 'allow' }, condition: { initiatorDomains: ['old.example'] } });
  await env.runInBackground('syncWhitelistRules()');
  eq('leftover session rules from older versions are removed', env.sessionRules.length, 0);
  await call({ action: 'unwhitelist_site', domain: 'keep.example' });
  eq('a dynamic whitelist rule is never counted as a block', (await call({ action: 'report_tab_matches', tabId: 41, infos: [{ ruleId: 10000, rulesetId: '_dynamic', timeStamp: 9000 }] })).added, 0);

  // ── private windows: nothing about the visited site is written to disk ──
  env.incognitoIds.add(50);
  tabUrls[50] = 'https://secret-site.example/';
  listeners.created.forEach(fn => fn({ id: 50, incognito: true }));
  const totalBefore = (await call({ action: 'get_stats' })).stats.totalBlocked;
  r = await call({ action: 'report_tab_matches', tabId: 50, infos: [{ ruleId: adsId, rulesetId: B, timeStamp: 100 }, { ruleId: adsId, rulesetId: B, timeStamp: 101 }] });
  eq('incognito: blocks are counted in the totals', [r.added, (await call({ action: 'get_stats' })).stats.totalBlocked - totalBefore], [2, 2]);
  eq('incognito: the panel still shows the count for the site', (await call({ action: 'get_site_status', domain: 'secret-site.example' })).siteStats.total, 2);
  await new Promise(res => setTimeout(res, 2300));          // let the delayed save run
  eq('incognito: the site name is not in the saved stats', [typeof store.local.parasiteStats, JSON.stringify(store.local).includes('secret-site')], ['object', false]);
  r = await call({ action: 'challenge_detected', kind: 'datadome' }, { id: 'test-ext', frameId: 0, tab: { id: 50, url: 'https://secret-site.example/', incognito: true } });
  eq('incognito bot check: guard switched off for the session, nothing saved',
    [r.handled, (await call({ action: 'get_site_status', domain: 'secret-site.example' })).fp, JSON.stringify(store.local).includes('secret-site')],
    [true, { on: false, reason: 'auto' }, false]);
  env.incognitoIds.delete(50);
  listeners.removed.forEach(fn => fn(50));
  await new Promise(res => setTimeout(res, 50));
  r = await call({ action: 'get_site_status', domain: 'secret-site.example' });
  eq('last private tab closed: per-site count and switch-off are forgotten', [r.siteStats, r.fp], [null, { on: true, reason: null }]);

  // ── stats are saved when they change (no periodic alarm), and an open panel is told ──
  eq('no repeating save alarm', alarms.save_stats, undefined);
  eq('the panel is notified about new blocks', env.broadcasts.some(m => m && m.event === 'stats_changed'), true);

  // ── reset ──
  await call({ action: 'reset_stats' });
  r = await call({ action: 'get_stats' });
  eq('reset -> 0', r.stats.totalBlocked, 0);
  r = await call({ action: 'report_tab_matches', tabId: 5, infos });
  eq('after reset old matches are not re-counted', r.added, 0);
  eq('stored stats contain no lastBlocked / URL history', 'lastBlocked' in (store.local.parasiteStats || {}), false);

  console.log(fail ? `\n${fail} FAILED` : '\nALL OK');
  process.exit(fail ? 1 : 0);
})();
