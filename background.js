// PARASITE CLOUD - BACKGROUND SERVICE WORKER
//  - imported filter lists (EasyList / EasyPrivacy / URLhaus) as extra DNR rulesets
//  - whitelist + pause really switch everything off (DNR allow rules AND content scripts)
//  - reliable stats without polling, native badge counter
//  - on-demand cosmetic filters (per-site shards)

importScripts('categories.js', 'selector-utils.js');
const { categorizeUrl } = self.PC_CATEGORIES;
const { isSafeSelector } = self.PC_SELECTORS;

// ─── CONSTANTS ───
const VERSION              = chrome.runtime.getManifest().version;
const WHITELIST_RULE_BASE  = 10000; // static rules use small ids, whitelist (dynamic) rules 10000+
const MAX_WHITELIST        = 2000;  // two dynamic rules per domain; Chrome allows 30,000
const MAX_PER_SITE         = 500;
const MAX_INGEST_PER_CALL  = 500;
const MAX_SITE_SELECTORS   = 500;

// chrome.declarativeNetRequest.getMatchedRules() is limited to 20 calls / 10 min
// unless the call comes from a user gesture (the popup). Stay well under it.
const QUERY_BUDGET         = 14;
const QUERY_WINDOW_MS      = 10 * 60 * 1000;
const REFRESH_DELAY_MS     = 2500;

const RULESET_IDS = ((chrome.runtime.getManifest().declarative_net_request || {}).rule_resources || [])
  .map(r => r.id);

// Content scripts that must disappear on whitelisted sites / while paused.
// They are registered dynamically (static manifest scripts cannot be excluded at runtime).
// fp: true = patches browser APIs (the fingerprint guard). That one can also be switched off per
// site, by the user or after the site showed a bot check. No site is excluded by default.
const SCRIPT_DEFS = [
  { id: 'pc-fingerprint-guard', js: ['fingerprint-guard.js'], world: 'MAIN', fp: true },
  { id: 'pc-cosmetic-generic',  css: ['cosmetic-generic.css'] }
];

const AUTO_FP_TTL_MS = 30 * 24 * 3600 * 1000;   // a site switched off automatically is retried after 30 days
const MAX_FP_CHOICES = 300;

const EMPTY_STATS = () => ({
  totalBlocked: 0, adsBlocked: 0, trackersBlocked: 0, recordersBlocked: 0,
  fingerprintersBlocked: 0, socialBlocked: 0, popupsBlocked: 0, minersBlocked: 0,
  perSite: {}   // { 'example.com': { total, ads, trackers, ... } }
});

let sessionStats = EMPTY_STATS();
// Private (incognito) windows: per-site counters live in memory only and are never written to disk
const incognitoSites = {};       // host -> same shape as sessionStats.perSite[host]
const incognitoTabs = new Set(); // ids of open incognito tabs
// bot-check switch-offs seen in incognito: never put in chrome.storage. (While it lasts, the host is part of the
// registered scripts' exclude list; that is dropped when the last private tab closes, or on the next start.)
const fpAutoVolatile = new Set();
let isProtectionEnabled = true;
let siteWhitelist = new Set();   // domains where everything is switched off

let ruleMeta = {};               // curated rule id -> [category, 'host/path']  (rule-meta.json)
let rulesetInfo = {};            // list ruleset id -> { short, category, allowMax }  (rulesets-info.json)
let watermarks = {};             // per-tab matched-rule events already counted: { ts, keys[] }
let userRules = {};              // element picker: host -> [selector]  (shared by the host and its subdomains)
let fpChoice = {};               // user's explicit fingerprint-guard choice per site: host -> true (on) | false (off)
let fpAuto = {};                 // sites switched off automatically after a bot-check page: host -> timestamp
const autoReloaded = new Set();  // `${tabId}|${host}` already reloaded once after an automatic switch-off (no loops)
const disabledRulesets = new Set();   // lists the user switched off in the popup
let resumeAt = 0;                // "pause for an hour": epoch ms when protection comes back, 0 = no timer
const liveUserCss = {};          // tabId -> Set(selector) injected one by one (so they can be removed live)

const CORE_RULESET = 'blocker_rules';    // curated rules: cannot be switched off individually
const RESUME_ALARM = 'pc_resume';
const MAX_USER_HOSTS = 300;
const MAX_USER_RULES_PER_HOST = 100;

const hasDebugAPI = !!chrome.declarativeNetRequest.onRuleMatchedDebug;

// ─────────────────────────────────────────────────────────────────
// STARTUP — everything async happens before any message is answered
// ─────────────────────────────────────────────────────────────────
async function readJson(file) {
  const res = await fetch(chrome.runtime.getURL(file));
  return res.json();
}

async function loadMeta() {
  try { ruleMeta = await readJson('rule-meta.json'); }
  catch (e) { console.error('[Parasite Cloud] rule-meta.json:', e); }
  try {
    const list = await readJson('rulesets-info.json');
    rulesetInfo = Object.fromEntries(list.map(r => [r.id, r]));
  } catch (e) { console.error('[Parasite Cloud] rulesets-info.json:', e); }
}

async function init() {
  let local = {}, session = {};
  try {
    [local, session] = await Promise.all([
      chrome.storage.local.get(['parasiteStats', 'protectionEnabled', 'siteWhitelist', 'userRules', 'disabledRulesets', 'resumeAt', 'fpChoice', 'fpAuto']),
      chrome.storage.session.get(['watermarks']).catch(() => ({})),
      loadMeta()
    ]);
  } catch (e) {
    // a broken profile must not leave the user without protection: carry on with defaults
    console.error('[Parasite Cloud] Could not read saved settings, using defaults:', e);
  }

  try {
    for (const t of await chrome.tabs.query({})) if (t.incognito) incognitoTabs.add(t.id);
  } catch (e) { /* no tabs yet */ }

  if (local.parasiteStats && typeof local.parasiteStats === 'object') {
    sessionStats = { ...EMPTY_STATS(), ...local.parasiteStats };
    if (!sessionStats.perSite) sessionStats.perSite = {};
    delete sessionStats.lastBlocked; // no longer kept (privacy)
  }
  isProtectionEnabled = local.protectionEnabled !== false;
  if (Array.isArray(local.siteWhitelist)) {
    siteWhitelist = new Set(local.siteWhitelist.filter(d => typeof d === 'string' && d && cleanDomain(d) === d).slice(0, MAX_WHITELIST));
  }
  if (local.userRules && typeof local.userRules === 'object' && !Array.isArray(local.userRules)) {
    for (const [h, list] of Object.entries(local.userRules)) {
      if (Array.isArray(list)) userRules[h] = list.filter(s => typeof s === 'string');
    }
  }
  if (local.fpChoice && typeof local.fpChoice === 'object') {
    for (const [h, v] of Object.entries(local.fpChoice)) if (typeof v === 'boolean' && cleanDomain(h) === h) fpChoice[h] = v;
  }
  if (local.fpAuto && typeof local.fpAuto === 'object') {
    for (const [h, ts] of Object.entries(local.fpAuto)) {
      if (Number.isFinite(ts) && Date.now() - ts < AUTO_FP_TTL_MS && cleanDomain(h) === h) fpAuto[h] = ts;   // expired entries are dropped
    }
  }
  if (Array.isArray(local.disabledRulesets)) {
    for (const id of local.disabledRulesets) if (RULESET_IDS.includes(id) && id !== CORE_RULESET) disabledRulesets.add(id);
  }
  if (session && session.watermarks) watermarks = session.watermarks;

  // "pause for an hour": the alarm may have fired while the browser / service worker was gone
  resumeAt = Number(local.resumeAt) || 0;
  if (resumeAt) {
    if (resumeAt <= Date.now()) {
      resumeAt = 0;
      isProtectionEnabled = true;
      try {
        await chrome.storage.local.set({ protectionEnabled: true });
        await chrome.storage.local.remove('resumeAt');
      } catch (e) { /* retried on the next start */ }
    } else {
      chrome.alarms.create(RESUME_ALARM, { when: resumeAt });
    }
  }

  await syncWhitelistRules();
  await applyRuleset(isProtectionEnabled);
  await syncContentScripts();

  // Native per-tab badge counter: no polling, no feedback API quota
  try {
    await chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: true });
    await chrome.action.setBadgeBackgroundColor({ color: '#00cc66' });
  } catch (e) {
    console.error('[Parasite Cloud] Badge setup failed:', e);
  }
}
// never rejects: a failed start-up step must not stop the popup and content scripts from getting answers
const stateReady = init().catch((e) => console.error('[Parasite Cloud] Start-up failed:', e));

// Wake the service worker when the browser starts, so an expired "pause for 1 h" ends and the
// whitelist / content scripts are in sync before the first page loads.
chrome.runtime.onStartup.addListener(() => {});

// Which rulesets should run right now: nothing while paused, otherwise everything the user has not switched off
async function applyRuleset(enabled) {
  const want = enabled ? RULESET_IDS.filter(id => !disabledRulesets.has(id)) : [];
  try {
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds: want,
      disableRulesetIds: RULESET_IDS.filter(id => !want.includes(id))
    });
  } catch (e) {
    console.error('[Parasite Cloud] Failed to update rulesets:', e);
  }
}

async function syncProtectionState(enabled) {
  isProtectionEnabled = enabled;
  await chrome.storage.local.set({ protectionEnabled: enabled });
  await applyRuleset(enabled);
  await syncContentScripts();
}

// Pause for a while; an alarm switches protection back on (also survives a service-worker restart)
async function pauseFor(minutes) {
  resumeAt = Date.now() + minutes * 60000;
  await chrome.storage.local.set({ resumeAt });
  chrome.alarms.create(RESUME_ALARM, { when: resumeAt });
  await syncProtectionState(false);
}

async function clearPauseTimer() {
  if (!resumeAt) return;
  resumeAt = 0;
  chrome.alarms.clear(RESUME_ALARM);
  await chrome.storage.local.remove('resumeAt');
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== RESUME_ALARM) return;
  await stateReady;
  await clearPauseTimer();
  await syncProtectionState(true);
  tellPopup('state_changed');
});

// Message to our own open pages (the toolbar popup). Web pages and content scripts never receive it.
function tellPopup(event) {
  try {
    const p = chrome.runtime.sendMessage({ event });
    if (p && p.catch) p.catch(() => {});            // popup not open
  } catch (e) { /* popup not open */ }
}

// ─────────────────────────────────────────────────────────────────
// WHITELIST
//  - DNR: per domain one allow rule for requests initiated by the site (priority 10) and one
//    for navigations to it (so tracking-parameter stripping is skipped there too).
//    Ids are positions in the sorted list, so two domains can never collide.
//    They are DYNAMIC rules: Chrome keeps them across restarts, so a whitelisted site is never
//    blocked in the moment between browser start and this service worker waking up.
//  - Content scripts: re-registered with excludeMatches for every whitelisted domain.
// ─────────────────────────────────────────────────────────────────
function cleanDomain(domain) {
  if (!domain || typeof domain !== 'string' || domain.length > 253) return '';
  return domain.toLowerCase().replace(/^www\./, '').replace(/[^a-z0-9.\-]/g, '');
}

function isWhitelistedHost(host) {
  host = cleanDomain(host);
  while (host) {
    if (siteWhitelist.has(host)) return true;
    const dot = host.indexOf('.');
    if (dot === -1) return false;
    host = host.slice(dot + 1);
  }
  return false;
}

async function syncWhitelistRules() {
  const domains = [...siteWhitelist].sort();
  const addRules = [];
  domains.forEach((domain, i) => {
    addRules.push({
      id: WHITELIST_RULE_BASE + i * 2, priority: 10, action: { type: 'allow' },
      condition: { initiatorDomains: [domain] }
    });
    addRules.push({
      id: WHITELIST_RULE_BASE + i * 2 + 1, priority: 10, action: { type: 'allow' },
      condition: { requestDomains: [domain], resourceTypes: ['main_frame'] }
    });
  });
  const dnr = chrome.declarativeNetRequest;
  const shape = (rules) => JSON.stringify(rules.map(r => [r.id, r.condition.initiatorDomains || r.condition.requestDomains]).sort((a, b) => a[0] - b[0]));
  try {
    // versions before 9.7 kept these as session rules: drop leftovers so a removed site is really removed
    const stale = await dnr.getSessionRules();
    if (stale.length) await dnr.updateSessionRules({ removeRuleIds: stale.map(r => r.id) });

    const existing = await dnr.getDynamicRules();
    if (shape(existing) === shape(addRules)) return;      // nothing to write (the usual case on start-up)
    await dnr.updateDynamicRules({ removeRuleIds: existing.map(r => r.id), addRules });
  } catch (e) {
    console.error('[Parasite Cloud] Failed to sync whitelist rules:', e);
  }
}

// ─────────────────────────────────────────────────────────────────
// FINGERPRINT GUARD PER SITE
//  On everywhere by default. Off after an automatic bot-check detection (fpAuto, 30 days), and the user
//  can switch it on / off per site (fpChoice, strongest).
// ─────────────────────────────────────────────────────────────────
// domains whose scripts must NOT be registered: auto + user "off", minus anything the user forced on
function fpExcludedDomains() {
  const off = new Set([...Object.keys(fpAuto), ...fpAutoVolatile]);
  for (const [h, v] of Object.entries(fpChoice)) if (v === false) off.add(h);
  const forcedOn = Object.entries(fpChoice).filter(([, v]) => v === true).map(([h]) => h);
  return [...off].filter(e => !forcedOn.some(h => h === e || h.endsWith('.' + e))).sort();
}

// { on, reason }  reason: 'user' | 'auto' | null   (consistent with what is registered above)
function fpStatus(host) {
  host = cleanDomain(host);
  const chain = [...new Set([host, ...hostChain(host)])].filter(Boolean);
  const excluded = new Set(fpExcludedDomains());
  const hit = chain.find(h => excluded.has(h));
  if (!hit) return { on: true, reason: chain.some(h => fpChoice[h] === true) ? 'user' : null };
  if (fpChoice[hit] === false) return { on: false, reason: 'user' };
  return { on: false, reason: 'auto' };
}

const saveFpState = () => chrome.storage.local.set({ fpChoice, fpAuto });

let scriptSync = Promise.resolve();
function syncContentScripts() {
  scriptSync = scriptSync.then(doSyncContentScripts).catch((e) => {
    console.error('[Parasite Cloud] Failed to sync content scripts:', e);
  });
  return scriptSync;
}

async function doSyncContentScripts() {
  const registered = await chrome.scripting.getRegisteredContentScripts();
  // everything registered is ours, including ids an older version used (pc-popup-blocker, removed in 9.7.1):
  // a leftover registration would point at a file that no longer exists
  const ours = registered;

  if (!isProtectionEnabled) {
    if (ours.length) await chrome.scripting.unregisterContentScripts({ ids: ours.map(r => r.id) });
    return;
  }

  const pattern = (d) => `*://*.${d}/*`;
  const excludeAll = [...siteWhitelist].sort().map(pattern);                              // whitelisted: everything off
  const excludeFp = [...new Set([...siteWhitelist, ...fpExcludedDomains()])].sort().map(pattern);   // + guard-off sites
  const defs = SCRIPT_DEFS.map(d => ({
    id: d.id,
    matches: ['<all_urls>'],
    ...((d.fp ? excludeFp : excludeAll).length ? { excludeMatches: d.fp ? excludeFp : excludeAll } : {}),
    ...(d.js ? { js: d.js } : {}),
    ...(d.css ? { css: d.css } : {}),
    ...(d.world ? { world: d.world } : {}),
    runAt: 'document_start',
    allFrames: true,
    matchOriginAsFallback: true,
    persistAcrossSessions: true
  }));

  const sig = (x) => JSON.stringify([x.id, x.excludeMatches || [], x.js || [], x.css || [], x.world || 'ISOLATED']);
  const unchanged = ours.length === defs.length && defs.every(d => ours.some(r => sig(r) === sig(d)));
  if (unchanged) return;

  if (ours.length) await chrome.scripting.unregisterContentScripts({ ids: ours.map(r => r.id) });
  await chrome.scripting.registerContentScripts(defs);
}

async function addToWhitelist(domain) {
  domain = cleanDomain(domain);
  if (!domain) return false;
  if (!siteWhitelist.has(domain) && siteWhitelist.size >= MAX_WHITELIST) return false;
  siteWhitelist.add(domain);
  await chrome.storage.local.set({ siteWhitelist: [...siteWhitelist] });
  await syncWhitelistRules();
  await syncContentScripts();
  return true;
}

async function removeFromWhitelist(domain) {
  domain = cleanDomain(domain);
  if (!domain) return false;
  // remove the host itself and any parent domain that whitelists it
  for (const d of [...siteWhitelist]) {
    if (domain === d || domain.endsWith('.' + d)) siteWhitelist.delete(d);
  }
  await chrome.storage.local.set({ siteWhitelist: [...siteWhitelist] });
  await syncWhitelistRules();
  await syncContentScripts();
  return true;
}

// ─────────────────────────────────────────────────────────────────
// COSMETIC FILTERS — per-site selectors from 256 hash shards, looked up on demand
// ─────────────────────────────────────────────────────────────────
const shardCache = new Map();

function shardOf(host) {
  let h = 5381;
  for (let i = 0; i < host.length; i++) h = ((h << 5) + h + host.charCodeAt(i)) >>> 0;
  return h & 0xff;
}

async function loadShard(i) {
  if (shardCache.has(i)) return shardCache.get(i);
  let data = {};
  try { data = await readJson(`cosmetic/${i.toString(16).padStart(2, '0')}.json`); } catch (e) {}
  if (shardCache.size >= 24) shardCache.delete(shardCache.keys().next().value);
  shardCache.set(i, data);
  return data;
}

// Annoyance filters are stored next to the EasyList ones under "a:" + host, and used only while that list is on.
const ANNOYANCES = 'annoyances';
const annoyancesOn = () => RULESET_IDS.includes(ANNOYANCES) && !disabledRulesets.has(ANNOYANCES);

async function siteSelectors(host) {
  const out = new Set();
  const annoy = annoyancesOn();
  let h = host;
  while (h && h.includes('.')) {                  // a.b.example.com, b.example.com, example.com
    const shard = await loadShard(shardOf(h));
    if (shard[h]) for (const s of shard[h]) if (isSafeSelector(s)) out.add(s);
    const a = annoy && Object.hasOwn(shard, 'a:' + h) ? shard['a:' + h] : null;
    if (a) for (const s of a) if (isSafeSelector(s)) out.add(s);
    h = h.slice(h.indexOf('.') + 1);
  }
  return [...out].slice(0, MAX_SITE_SELECTORS);
}

// Inject the site CSS from the background: immune to the page's CSP, invisible to page scripts
// (no <style> node to find or remove). One rule per line so one bad selector can't void the others.
async function injectSiteCss(sender, selectors) {
  if (!selectors.length || !sender.tab) return false;
  try {
    await chrome.scripting.insertCSS({
      target: { tabId: sender.tab.id, frameIds: [sender.frameId || 0] },
      css: selectors.map(s => `${s}{display:none!important}`).join('\n'),
      origin: 'USER'
    });
    return true;
  } catch (e) {
    return false;            // content script falls back to its own <style>
  }
}

// ─────────────────────────────────────────────────────────────────
// GENERIC COSMETIC FILTERS (EasyList "##.ad-banner"), hit-based
// The page reports the classes / ids it actually uses; only selectors whose head token occurs on the
// page are injected, so 13k generic selectors cost nothing on pages that match none of them.
// ─────────────────────────────────────────────────────────────────
const MAX_GENERIC_PER_TAB = 4000;
const MAX_TOKENS_PER_CALL = 3000;
let genericData = null;          // { index: { c, i }, hideOff: Set(host), unhide: Map(host -> Set(selector)), annoy: { c, i, hideOff } }
const genericInjected = {};      // tabId -> Set(selector) already injected on the current page

async function loadGeneric() {
  if (genericData) return genericData;
  const [index, meta, annoy] = await Promise.all([
    readJson('cosmetic-generic-index.json'), readJson('cosmetic-meta.json'),
    readJson('cosmetic-annoyances-index.json').catch(() => ({ c: {}, i: {}, generichide: [] }))
  ]);
  genericData = {
    index,
    hideOff: new Set(meta.generichide),
    unhide: new Map(Object.entries(meta.unhide).map(([h, s]) => [h, new Set(s)])),
    annoy: { c: annoy.c || {}, i: annoy.i || {}, hideOff: new Set(annoy.generichide || []) }
  };
  return genericData;
}

function hostChain(host) {       // a.b.example.com -> [a.b.example.com, b.example.com, example.com]
  const out = [];
  let h = host;
  while (h && h.includes('.')) { out.push(h); h = h.slice(h.indexOf('.') + 1); }
  return out;
}

async function injectGenericHits(msg, sender) {
  if (!sender.tab || !(sender.tab.id > 0) || (sender.frameId || 0) !== 0) return 0;
  const host = hostOf(sender.tab.url || '');
  if (!host || !isProtectionEnabled || isWhitelistedHost(host)) return 0;

  const data = await loadGeneric();
  const chain = hostChain(host);
  if (chain.some(h => data.hideOff.has(h))) return 0;          // EasyList: "$generichide" on this site

  const tabId = sender.tab.id;
  const done = genericInjected[tabId] || (genericInjected[tabId] = new Set());
  if (done.size >= MAX_GENERIC_PER_TAB) return 0;

  const tokens = (arr) => (Array.isArray(arr) ? arr.slice(0, MAX_TOKENS_PER_CALL) : [])
    .filter(t => typeof t === 'string' && t.length > 0 && t.length <= 60);
  const fresh = [];
  const consider = (selectors) => {
    if (!selectors) return;
    for (const s of selectors) {
      if (done.has(s)) continue;
      done.add(s);
      if (chain.some(h => { const u = data.unhide.get(h); return u && u.has(s); })) continue;   // "host#@#selector"
      if (isSafeSelector(s)) fresh.push(s);
    }
  };
  const annoy = annoyancesOn() && !chain.some(h => data.annoy.hideOff.has(h)) ? data.annoy : null;
  for (const c of tokens(msg.classes)) {
    consider(Object.hasOwn(data.index.c, c) ? data.index.c[c] : null);
    if (annoy) consider(Object.hasOwn(annoy.c, c) ? annoy.c[c] : null);
  }
  for (const i of tokens(msg.ids)) {
    consider(Object.hasOwn(data.index.i, i) ? data.index.i[i] : null);
    if (annoy) consider(Object.hasOwn(annoy.i, i) ? annoy.i[i] : null);
  }
  if (fresh.length === 0) return 0;

  try {
    await chrome.scripting.insertCSS({
      target: { tabId, frameIds: [0] },
      css: fresh.map(s => `${s}{display:none!important}`).join(String.fromCharCode(10)),
      origin: 'USER'
    });
    return fresh.length;
  } catch (e) {
    return 0;
  }
}

// ─────────────────────────────────────────────────────────────────
// USER RULES — elements the user hid with the picker (stored locally, per site)
// ─────────────────────────────────────────────────────────────────
function userSelectorsFor(host) {
  const out = [];
  for (const h of new Set([host, ...hostChain(host)])) {
    for (const s of userRules[h] || []) if (isSafeSelector(s)) out.push(s);
  }
  return out;
}

function addUserRule(host, selector) {
  if (!host || typeof selector !== 'string' || selector.length > 300 || !isSafeSelector(selector)) {
    return { ok: false, reason: 'bad-selector' };
  }
  if (!userRules[host]) {
    if (Object.keys(userRules).length >= MAX_USER_HOSTS) return { ok: false, reason: 'too-many-sites' };
    userRules[host] = [];
  }
  const list = userRules[host];
  if (list.includes(selector)) return { ok: true, existed: true };
  if (list.length >= MAX_USER_RULES_PER_HOST) return { ok: false, reason: 'too-many-rules' };
  list.push(selector);
  return { ok: true };
}

const saveUserRules = () => chrome.storage.local.set({ userRules });

// Take a rule off the live page if we injected it individually; otherwise the page needs a reload
async function removeLiveCss(tabId, selector) {
  const live = liveUserCss[tabId];
  if (!Number.isInteger(tabId) || !live || !live.has(selector)) return false;
  try {
    await chrome.scripting.removeCSS({
      target: { tabId, frameIds: [0] }, css: `${selector}{display:none!important}`, origin: 'USER'
    });
    live.delete(selector);
    return true;
  } catch (e) { return false; }
}

async function startPicker(tabId) {
  if (!Number.isInteger(tabId)) return { success: false, reason: 'no-tab' };
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch (e) { return { success: false, reason: 'no-tab' }; }
  if (!tab.url || !/^https?:/i.test(tab.url)) return { success: false, reason: 'unsupported-page' };
  const host = hostOf(tab.url);
  if (!isProtectionEnabled) return { success: false, reason: 'paused' };
  if (isWhitelistedHost(host)) return { success: false, reason: 'whitelisted' };
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['picker.js'] });
    return { success: true, stopped: !!(res && res[0] && res[0].result === 'stopped') };   // second click = picker off
  } catch (e) {
    return { success: false, reason: 'inject-failed' };
  }
}

function rulesetList() {
  const core = { id: CORE_RULESET, short: 'Core rules', label: 'Parasite core rules (ads, trackers, miners, tracking parameters)',
    count: Object.keys(ruleMeta).length, locked: true, enabled: true };
  const lists = RULESET_IDS.filter(id => id !== CORE_RULESET).map(id => {
    const info = rulesetInfo[id] || {};
    return { id, short: info.short || id, label: info.label || id, count: info.count || 0, locked: false, enabled: !disabledRulesets.has(id) };
  });
  return [core, ...lists];
}

// ─────────────────────────────────────────────────────────────────
// STATS
// ─────────────────────────────────────────────────────────────────
// Stats are written only when they changed, shortly after the change. (Versions before 9.7 used a
// repeating 30 s alarm, which woke the service worker all day long for nothing.) The service worker
// stays alive for 30 s after its last event, so a 2 s timer always gets to run.
chrome.alarms.clear('save_stats');
const SAVE_DELAY_MS = 2000;
const NOTIFY_DELAY_MS = 800;
let saveTimer = null;
let notifyTimer = null;

function persistStats() {
  return chrome.storage.local.set({ parasiteStats: sessionStats });
}

function statsChanged() {
  if (!saveTimer) {
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persistStats().catch((e) => console.error('[Parasite Cloud] Could not save stats:', e));
    }, SAVE_DELAY_MS);
  }
  // tell an open popup (extension pages only; web pages never receive this)
  if (!notifyTimer) {
    notifyTimer = setTimeout(() => { notifyTimer = null; tellPopup('stats_changed'); }, NOTIFY_DELAY_MS);
  }
}

const EMPTY_SITE = () => ({
  total: 0, ads: 0, trackers: 0, recorders: 0,
  fingerprint: 0, social: 0, popups: 0, miners: 0, analytics: 0
});

function bumpSite(store, domain, category) {
  if (!Object.hasOwn(store, domain)) {
    const keys = Object.keys(store);
    if (keys.length >= MAX_PER_SITE) {
      // Evict the 100 sites with the lowest totals
      keys.sort((a, b) => store[a].total - store[b].total);
      for (let i = 0; i < 100 && i < keys.length; i++) delete store[keys[i]];
    }
    store[domain] = EMPTY_SITE();
  }
  const site = store[domain];
  site.total++;
  if (site[category] !== undefined) site[category]++; else site.trackers++;
}

function updateStats(category, initiatorDomain, incognito) {
  statsChanged();
  sessionStats.totalBlocked++;

  switch (category) {
    case 'ads':         sessionStats.adsBlocked++;            break;
    case 'recorders':   sessionStats.recordersBlocked++;      break;
    case 'fingerprint': sessionStats.fingerprintersBlocked++; break;
    case 'social':      sessionStats.socialBlocked++;         break;
    case 'popups':      sessionStats.popupsBlocked++;         break;
    case 'miners':      sessionStats.minersBlocked++;         break;
    default:            sessionStats.trackersBlocked++;       // analytics + generic trackers
  }

  if (!initiatorDomain) return;
  // sites visited in a private window are counted in memory only: nothing about them reaches the disk
  bumpSite(incognito ? incognitoSites : sessionStats.perSite, initiatorDomain, category);
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
}

// Which rules count as "a block"? getMatchedRules() also reports allow rules (whitelist session
// rules, EasyList exceptions); in every list ruleset the allow rules have the lowest ids.
function isBlockMatch(rulesetId, ruleId) {
  if (rulesetId === '_session' || rulesetId === '_dynamic') return false;
  if (!rulesetId && ruleId >= WHITELIST_RULE_BASE) return false;
  const info = rulesetInfo[rulesetId];
  if (info) return ruleId > (info.allowMax || 0);
  return true;
}

// category of the rule that matched: a list ruleset has one category, or id ranges ([last id, category], ascending)
// when it mixes groups (annoyances: pop-ups, then social buttons); curated rules carry their own
function categoryOf(rulesetId, ruleId) {
  const info = rulesetInfo[rulesetId];
  if (info) {
    if (Array.isArray(info.ranges)) for (const [last, cat] of info.ranges) if (ruleId <= last) return cat;
    return info.category;
  }
  return (ruleMeta[ruleId] || ['trackers'])[0];
}

// ─────────────────────────────────────────────────────────────────
// BLOCK DETECTION
//
//  * Developer mode (unpacked): onRuleMatchedDebug gives real-time events with URLs.
//  * Everyone else: getMatchedRules() snapshots, ingested through a watermark so a
//    rule match is never counted twice. Snapshots come from
//      - the popup (user gesture → exempt from Chrome's quota), and
//      - the background, throttled by a token budget (tab load / tab switch).
//  The toolbar badge is Chrome's own action counter (displayActionCountAsBadgeText).
// ─────────────────────────────────────────────────────────────────
const matchKey = (i) => `${i.rulesetId || ''}:${i.ruleId}_${i.timeStamp}`;

async function ingestMatches(tabId, infos) {
  await stateReady;
  if (!isProtectionEnabled || !Array.isArray(infos) || infos.length === 0) return 0;

  const wm = watermarks[tabId] || { ts: 0, keys: [] };
  const edge = new Set(wm.keys);

  const sorted = infos
    .filter(i => i && Number.isFinite(i.ruleId) && Number.isFinite(i.timeStamp))
    .sort((a, b) => a.timeStamp - b.timeStamp);

  const fresh = [];
  for (const i of sorted) {
    if (i.timeStamp < wm.ts) continue;                       // already counted
    if (i.timeStamp === wm.ts && edge.has(matchKey(i))) continue;
    fresh.push(i);
    if (fresh.length >= MAX_INGEST_PER_CALL) break;
  }
  if (fresh.length === 0) return 0;

  let newTs = wm.ts;
  let newKeys = new Set(wm.keys);
  for (const i of fresh) {
    if (i.timeStamp > newTs) { newTs = i.timeStamp; newKeys = new Set(); }
    newKeys.add(matchKey(i));
  }
  watermarks[tabId] = { ts: newTs, keys: [...newKeys] };
  chrome.storage.session.set({ watermarks }).catch(() => {});

  let initiatorDomain = '', incognito = incognitoTabs.has(tabId);
  try {
    const tab = await chrome.tabs.get(tabId);
    initiatorDomain = hostOf(tab.url || '');
    incognito = !!tab.incognito;
  } catch (e) {}

  let counted = 0;
  for (const i of fresh) {
    if (!isBlockMatch(i.rulesetId, i.ruleId)) continue;
    updateStats(categoryOf(i.rulesetId, i.ruleId), initiatorDomain, incognito);
    counted++;
  }
  return counted;
}

// Background-initiated snapshot, throttled to stay under Chrome's quota
let queryTimes = [];
function takeQueryBudget() {
  const now = Date.now();
  queryTimes = queryTimes.filter(t => now - t < QUERY_WINDOW_MS);
  if (queryTimes.length >= QUERY_BUDGET) return false;
  queryTimes.push(now);
  return true;
}

async function refreshTab(tabId) {
  await stateReady;
  if (hasDebugAPI || !isProtectionEnabled || !(tabId > 0)) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.url || !/^https?:/i.test(tab.url)) return;
    if (!takeQueryBudget()) return;
    const result = await chrome.declarativeNetRequest.getMatchedRules({ tabId });
    const infos = (result.rulesMatchedInfo || []).map(m => ({
      ruleId: m.rule.ruleId, rulesetId: m.rule.rulesetId, timeStamp: m.timeStamp
    }));
    await ingestMatches(tabId, infos);
  } catch (e) {
    // tab closed / quota hit — nothing to do
  }
}

const refreshTimers = {};
function scheduleRefresh(tabId, delay = REFRESH_DELAY_MS) {
  if (hasDebugAPI) return;
  clearTimeout(refreshTimers[tabId]);
  refreshTimers[tabId] = setTimeout(() => { delete refreshTimers[tabId]; refreshTab(tabId); }, delay);
}

if (hasDebugAPI) {
  chrome.declarativeNetRequest.onRuleMatchedDebug.addListener(async (info) => {
    await stateReady;                                    // incognitoTabs / whitelist must be loaded first
    if (!isProtectionEnabled) return;
    const { rulesetId, ruleId } = info.rule;
    if (!isBlockMatch(rulesetId, ruleId)) return;

    const initiatorDomain = hostOf(info.request.initiator || '');
    if (initiatorDomain && isWhitelistedHost(initiatorDomain)) return;

    let category = categorizeUrl(info.request.url);      // finer than the list-level category
    if (category === 'trackers') category = categoryOf(rulesetId, ruleId);
    // Chrome reports requests from a private window WITHOUT their tab (tabId -1), so while any private tab
    // is open, a request we cannot place is treated as private: its site is never written to disk.
    const tabId = info.request.tabId;
    const incognito = incognitoTabs.has(tabId) || (!(tabId >= 0) && incognitoTabs.size > 0);
    updateStats(category, initiatorDomain, incognito);
  });
}

// ─── tab lifecycle ───
chrome.tabs.onCreated.addListener((tab) => { if (tab.incognito) incognitoTabs.add(tab.id); });

chrome.tabs.onRemoved.addListener((tabId) => {
  incognitoTabs.delete(tabId);
  if (incognitoTabs.size === 0) {                 // last private tab closed: forget everything about that session
    for (const k of Object.keys(incognitoSites)) delete incognitoSites[k];
    if (fpAutoVolatile.size) { fpAutoVolatile.clear(); syncContentScripts(); }
  }
  clearTimeout(refreshTimers[tabId]);
  delete refreshTimers[tabId];
  delete genericInjected[tabId];
  delete liveUserCss[tabId];
  if (watermarks[tabId]) {
    delete watermarks[tabId];
    chrome.storage.session.set({ watermarks }).catch(() => {});
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    delete genericInjected[tabId];       // a new document: injected CSS is gone
    delete liveUserCss[tabId];
  } else if (changeInfo.status === 'complete') {
    scheduleRefresh(tabId);
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => scheduleRefresh(tabId, 300));

// ─────────────────────────────────────────────────────────────────
// MESSAGES — only from our own extension (popup + content scripts)
// ─────────────────────────────────────────────────────────────────
function aggregateStats() {
  const s = sessionStats;
  return {
    totalBlocked: s.totalBlocked, adsBlocked: s.adsBlocked, trackersBlocked: s.trackersBlocked,
    recordersBlocked: s.recordersBlocked, fingerprintersBlocked: s.fingerprintersBlocked,
    socialBlocked: s.socialBlocked, popupsBlocked: s.popupsBlocked, minersBlocked: s.minersBlocked
  };
}

const HANDLERS = {
  async get_stats() {
    return { stats: aggregateStats() };
  },

  async get_protection_state() {
    return { enabled: isProtectionEnabled, resumeAt };
  },

  async toggle_protection(msg) {
    if (typeof msg.enabled !== 'boolean') return { success: false };
    await clearPauseTimer();               // a manual choice replaces a running "pause for 1 h"
    await syncProtectionState(msg.enabled);
    return { success: true, enabled: msg.enabled };
  },

  async pause_for(msg) {
    const minutes = Number(msg.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return { success: false };
    await pauseFor(minutes);
    return { success: true, resumeAt };
  },

  // Filter lists the user can switch on / off (the core rules stay on)
  async get_rulesets() {
    return { rulesets: rulesetList() };
  },

  async set_ruleset(msg) {
    if (typeof msg.id !== 'string' || !RULESET_IDS.includes(msg.id) || msg.id === CORE_RULESET || typeof msg.enabled !== 'boolean') {
      return { success: false };
    }
    if (msg.enabled) disabledRulesets.delete(msg.id); else disabledRulesets.add(msg.id);
    await chrome.storage.local.set({ disabledRulesets: [...disabledRulesets] });
    await applyRuleset(isProtectionEnabled);
    return { success: true, rulesets: rulesetList() };
  },

  // ── element picker ──
  async start_picker(msg) {
    return startPicker(msg.tabId);
  },

  // sent by picker.js (sender = the page's tab) when the user confirms an element
  async add_user_rule(msg, sender) {
    if (!sender.tab || (sender.frameId || 0) !== 0) return { success: false };
    const host = hostOf(sender.tab.url || '');
    const res = addUserRule(host, msg.selector);
    if (!res.ok) return { success: false, reason: res.reason };
    await saveUserRules();
    const tabId = sender.tab.id;
    try {
      await chrome.scripting.insertCSS({
        target: { tabId, frameIds: [0] }, css: `${msg.selector}{display:none!important}`, origin: 'USER'
      });
      (liveUserCss[tabId] = liveUserCss[tabId] || new Set()).add(msg.selector);
    } catch (e) { /* the rule is saved; it applies on the next load */ }
    return { success: true, host };
  },

  async get_user_rules(msg) {
    const domain = cleanDomain(msg.domain);
    const rules = [];
    for (const h of new Set([domain, ...hostChain(domain)])) {
      for (const selector of userRules[h] || []) rules.push({ host: h, selector });
    }
    return { rules };
  },

  async remove_user_rule(msg) {
    const host = cleanDomain(msg.host);
    const list = userRules[host];
    if (!list || typeof msg.selector !== 'string' || !list.includes(msg.selector)) return { success: false };
    userRules[host] = list.filter(s => s !== msg.selector);
    if (userRules[host].length === 0) delete userRules[host];
    await saveUserRules();
    const live = await removeLiveCss(msg.tabId, msg.selector);
    return { success: true, needsReload: !live };
  },

  async clear_user_rules(msg) {
    const domain = cleanDomain(msg.domain);
    let needsReload = false, removed = 0;
    for (const h of new Set([domain, ...hostChain(domain)])) {
      for (const s of userRules[h] || []) {
        removed++;
        if (!(await removeLiveCss(msg.tabId, s))) needsReload = true;
      }
      delete userRules[h];
    }
    await saveUserRules();
    return { success: true, removed, needsReload: removed > 0 && needsReload };
  },

  async get_site_status(msg) {
    const domain = cleanDomain(msg.domain);
    return {
      isWhitelisted: isWhitelistedHost(domain),
      siteStats: (Object.hasOwn(sessionStats.perSite, domain) && sessionStats.perSite[domain]) ||
                 (Object.hasOwn(incognitoSites, domain) && incognitoSites[domain]) || null,
      fp: fpStatus(domain)
    };
  },

  // Fingerprint guard on / off for one site (the user's choice always wins over auto-detection)
  async set_fp_site(msg) {
    const domain = cleanDomain(msg.domain);
    if (!domain || typeof msg.enabled !== 'boolean') return { success: false };
    const had = Object.prototype.hasOwnProperty.call(fpChoice, domain);
    delete fpChoice[domain];
    const defaultOn = fpStatus(domain).on;          // what would happen without a personal choice
    if (defaultOn !== msg.enabled) {
      if (!had && Object.keys(fpChoice).length >= MAX_FP_CHOICES) return { success: false, reason: 'too-many-sites' };
      fpChoice[domain] = msg.enabled;
    }
    if (msg.enabled) {
      for (const h of Object.keys(fpAuto)) if (domain === h || domain.endsWith('.' + h)) delete fpAuto[h];
      for (const h of [...fpAutoVolatile]) if (domain === h || domain.endsWith('.' + h)) fpAutoVolatile.delete(h);
    }
    await saveFpState();
    await syncContentScripts();
    return { success: true, fp: fpStatus(domain) };
  },

  // content script (challenge.js): "this page is a bot-protection challenge". The guard is switched off
  // for the site and the page is reloaded once, so one tampered fingerprint does not lock the user out.
  async challenge_detected(msg, sender) {
    if (!sender.tab || (sender.frameId || 0) !== 0) return { handled: false };
    const host = hostOf(sender.tab.url || '');
    if (!host || !isProtectionEnabled || isWhitelistedHost(host) || !fpStatus(host).on) return { handled: false };
    if (sender.tab.incognito) {
      // private window: remember it for this private session only, not in our saved settings
      if (fpAutoVolatile.size < MAX_FP_CHOICES) { fpAutoVolatile.add(host); await syncContentScripts(); }
    } else if (!Object.prototype.hasOwnProperty.call(fpAuto, host) && Object.keys(fpAuto).length < MAX_FP_CHOICES) {
      fpAuto[host] = Date.now();
      await saveFpState();
      await syncContentScripts();
    }
    const key = `${sender.tab.id}|${host}`;
    let reloaded = false;
    if (!autoReloaded.has(key)) {
      autoReloaded.add(key);
      try { await chrome.tabs.reload(sender.tab.id); reloaded = true; } catch (e) { /* tab gone */ }
    }
    return { handled: true, reloaded, kind: typeof msg.kind === 'string' ? msg.kind.slice(0, 20) : '' };
  },

  // Content scripts (cosmetic, consent, consent-frame) ask this first: are we active on this page?
  async get_page_context(msg, sender) {
    // a frame is judged by the page it sits in, never by what it says about itself
    const inFrame = (sender.frameId || 0) !== 0;
    const host = cleanDomain((!inFrame && msg.hostname) || (sender.tab && hostOf(sender.tab.url)));
    const whitelisted = isWhitelistedHost(host);
    const active = isProtectionEnabled && !whitelisted;
    if (msg.statusOnly === true) return { active, whitelisted };      // consent-frame.js (inside a consent iframe)
    // the user's own hidden elements come first, then the list selectors for this site
    const selectors = active && host ? userSelectorsFor(host).concat(await siteSelectors(host)) : [];
    const cssInjected = await injectSiteCss(sender, selectors);
    return { active, whitelisted, cssInjected, selectors: cssInjected ? [] : selectors };
  },

  // The page reports the classes / ids it uses (batches); we inject the matching generic selectors
  async generic_hits(msg, sender) {
    return { injected: await injectGenericHits(msg, sender) };
  },

  async whitelist_site(msg) {
    return { success: await addToWhitelist(msg.domain) };
  },

  async unwhitelist_site(msg) {
    return { success: await removeFromWhitelist(msg.domain) };
  },

  // Popup sends a getMatchedRules() snapshot (user-gesture call, exempt from the quota)
  async report_tab_matches(msg) {
    if (!Number.isInteger(msg.tabId) || !Array.isArray(msg.infos) || msg.infos.length > 5000) {
      return { success: false };
    }
    const added = await ingestMatches(msg.tabId, msg.infos);
    return { success: true, added };
  },

  async reset_stats() {
    sessionStats = EMPTY_STATS();   // watermarks stay, so old matches are not re-counted
    for (const k of Object.keys(incognitoSites)) delete incognitoSites[k];
    await persistStats();
    return { success: true };
  }
};

// The only messages a content script (i.e. something running inside a web page) may send. Everything
// else changes settings or reads stats and must come from one of our own pages (the popup): even a
// compromised page process cannot fake that sender URL, so it cannot whitelist itself or pause protection.
const PAGE_ACTIONS = new Set(['get_page_context', 'generic_hits', 'add_user_rule', 'challenge_detected']);
const EXT_ORIGIN = chrome.runtime.getURL('');
const fromExtensionPage = (sender) => typeof sender.url === 'string' && sender.url.startsWith(EXT_ORIGIN);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!sender.id || sender.id !== chrome.runtime.id) return false;
  if (!msg || typeof msg.action !== 'string' || !Object.hasOwn(HANDLERS, msg.action)) return false;
  if (!PAGE_ACTIONS.has(msg.action) && !fromExtensionPage(sender)) return false;

  stateReady
    .then(() => HANDLERS[msg.action](msg, sender))
    .then(sendResponse)
    .catch((e) => sendResponse({ success: false, error: String(e && e.message || e) }));
  return true;
});

// ─────────────────────────────────────────────────────────────────
// ONBOARDING
// ─────────────────────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') chrome.tabs.create({ url: 'welcome.html' });
  stateReady.then(syncContentScripts);   // (re)register scripts after install / update
});

stateReady.then(async () => {
  try {
    const rulesets = await chrome.declarativeNetRequest.getEnabledRulesets();
    console.log(`[Parasite Cloud] v${VERSION} active. Rulesets:`, rulesets);
  } catch (e) { /* diagnostics only */ }
});
