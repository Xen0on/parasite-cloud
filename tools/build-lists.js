/**
 * PARASITE CLOUD - FILTER LIST CONVERTER
 * EasyList (+ Polish) / EasyPrivacy / Fanboy's Annoyances / Peter Lowe / URLhaus + CERT Polska / StevenBlack
 *   ->  Chrome declarativeNetRequest rulesets
 * (+ site-specific cosmetic filters sharded for on-demand lookup)
 *
 * Usage:
 *   node tools/build-lists.js            # use lists-cache/ if present, download otherwise
 *   node tools/build-lists.js --fetch    # force re-download
 *
 * Output:
 *   rulesets/easylist.json  rulesets/easyprivacy.json  rulesets/annoyances.json  rulesets/malware.json  rulesets/hosts.json
 *   rulesets-info.json      (id, path, category, label, count, priority order)
 *   cosmetic/*.json         (site-specific hide selectors, 256 shards by host hash; annoyances under "a:" + host)
 *   cosmetic-generic-index.json, cosmetic-annoyances-index.json, cosmetic-meta.json, cosmetic-generic.css
 *
 * Key trick: every plain "||host^" filter is merged into ONE rule using requestDomains,
 * so tens of thousands of hosts cost a few dozen rules of Chrome's static-rule budget.
 *
 * Licences: see THIRD_PARTY_LISTS.md (EasyList/EasyPrivacy CC BY-SA 3.0 / GPLv3 dual,
 * Peter Lowe free use, URLhaus CC0, StevenBlack MIT, CERT Polska free use incl. commercial).
 * Lists with non-commercial terms are NOT used.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { isSafeSelector } = require('../selector-utils.js');

const ROOT = path.join(__dirname, '..');
const CACHE = path.join(ROOT, 'lists-cache');
const OUT = path.join(ROOT, 'rulesets');
const COSM = path.join(ROOT, 'cosmetic');

const SOURCES = [
  { file: 'easylist.txt', url: 'https://easylist.to/easylist/easylist.txt' },
  { file: 'easyprivacy.txt', url: 'https://easylist.to/easylist/easyprivacy.txt' },
  { file: 'peterlowe.txt', url: 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext' },
  { file: 'urlhaus.txt', url: 'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-agh-online.txt' },
  { file: 'stevenblack.txt', url: 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts' },
  { file: 'easylistpolish.txt', url: 'https://easylist-downloads.adblockplus.org/easylistpolish.txt' },
  { file: 'fanboy-annoyance.txt', url: 'https://easylist.to/easylist/fanboy-annoyance.txt' },
  { file: 'cert-pl.txt', url: 'https://hole.cert.pl/domains/v2/domains.txt' }
];

// Fanboy's Annoyance List bundles EasyList Cookie (and EasyList Polish has a few cookie filters too); cookie notices are left to consent.js (it rejects them,
// hiding them instead can leave the page scroll-locked), so cookie sections and stray cookie filters are skipped.
const COOKIE_LINE = /cookie|consent|gdpr|didomi|onetrust|cookiebot|usercentrics|sourcepoint|quantcast/i;

// ruleset id -> which source files feed it. A file is a name or { file, ...options }:
//   protect   : drop block filters that hit PROTECTED_SUFFIXES (logins, support chats, consent, captchas)
//   sections  : keep only the "! *** list:path ***" sections whose path matches;  skipSections: drop these
//   skipLine  : drop block / hide filters matching this (exceptions are kept)
//   category  : statistics group of these rules, when it differs from the ruleset's own
//   format    : 'domains' = one plain domain per line (CERT Polska);  mainFrame: also block page loads
// hostsFormat: "0.0.0.0 domain" lines, converted to third-party-only host filters
// dedupe: hosts already blocked by these rulesets (unrestricted rules) are not repeated
// cosmetic: 'main' (always applied) or 'annoyances' (applied only while that list is switched on)
const RULESETS = [
  { id: 'easylist',    short: 'EasyList',    label: 'EasyList + EasyList Polish + Peter Lowe (ads)', category: 'ads',
    files: ['easylist.txt', 'peterlowe.txt', { file: 'easylistpolish.txt', protect: true, skipLine: COOKIE_LINE }], cosmetic: 'main' },
  { id: 'easyprivacy', short: 'EasyPrivacy', label: 'EasyPrivacy (trackers)',             category: 'analytics', files: ['easyprivacy.txt'] },
  { id: 'annoyances',  short: 'Annoyances',  label: "Fanboy's Annoyances without cookie notices (newsletter and notification pop-ups, social buttons, sticky videos)",
    category: 'popups', cosmetic: 'annoyances', files: [
      { file: 'fanboy-annoyance.txt', protect: true, sections: /fanboy_social/, skipLine: COOKIE_LINE, category: 'social' },
      { file: 'fanboy-annoyance.txt', protect: true, sections: /fanboy-addon\//, skipSections: /fanboy_social/, skipLine: COOKIE_LINE }
    ] },
  { id: 'malware',     short: 'Malware + phishing', label: 'URLhaus (malware hosts) + CERT Polska warning list (phishing, scam shops)', category: 'trackers',
    files: ['urlhaus.txt', { file: 'cert-pl.txt', format: 'domains', mainFrame: true, protect: true }] },
  { id: 'hosts',       short: 'StevenBlack', label: 'StevenBlack unified hosts (adware, malware)', category: 'trackers',
    files: ['stevenblack.txt'], hostsFormat: true, dedupe: ['easylist', 'easyprivacy', 'malware'] }
];

const ALL_TYPES = ['sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];
const TYPE_MAP = {
  script: 'script', image: 'image', stylesheet: 'stylesheet', css: 'stylesheet',
  xmlhttprequest: 'xmlhttprequest', xhr: 'xmlhttprequest',
  subdocument: 'sub_frame', frame: 'sub_frame', object: 'object', 'object-subrequest': 'object',
  media: 'media', font: 'font', ping: 'ping', websocket: 'websocket', other: 'other'
};
const IGNORED_TYPES = new Set(['document', 'doc', 'popup', 'popunder', 'elemhide', 'ehide',
  'generichide', 'ghide', 'specifichide', 'shide', 'genericblock', 'inline-script', 'inline-font']);

// Hosts the imported lists must never block (breaking them stalls pages more than it helps).
// imasdk: video players hang when the IMA SDK is missing; the ad *requests* are blocked anyway.
// Consent platforms must load so consent.js can reject on them; bot-protection / captcha scripts
// must load or sites show "press & hold" walls and endless captchas.
const NEVER_BLOCK_SUFFIXES = [
  'imasdk.googleapis.com',
  'cookielaw.org', 'onetrust.com', 'cookiebot.com', 'cookiepro.com', 'usercentrics.eu', 'usercentrics.com',
  'didomi.io', 'trustarc.com', 'truste.com', 'privacy-mgmt.com', 'sourcepoint.com', 'consensu.org',
  'iubenda.com', 'osano.com', 'termly.io',
  'px-cloud.net', 'perimeterx.net', 'px-cdn.net', 'datadome.co', 'hcaptcha.com', 'recaptcha.net',
  // more bot protection / captcha: even their "telemetry" calls feed the verdict, a blocked one means a challenge
  'captcha-delivery.com', 'awswaf.com', 'challenges.cloudflare.com', 'arkoselabs.com', 'funcaptcha.com', 'geetest.com',
  'incapsula.com', 'perfdrive.com', 'kasada.io'
];
const neverBlockedHost = (h) => NEVER_BLOCK_SUFFIXES.some(s => h === s || h.endsWith('.' + s));
const NEVER_BLOCK_URL = new RegExp(NEVER_BLOCK_SUFFIXES.map(s => s.replace(/[.]/g, '\\.')).join('|'), 'i');

// Lists added in 9.8 (EasyList Polish, Fanboy's Annoyances, CERT Polska) are held to the same promises as the
// core rules (DROP in build-rules.js): nothing on these hosts is blocked, not even a sound file or a counter.
// Logins (Facebook / Google / Apple / Microsoft), support chats, consent platforms, captchas, content widgets.
const PROTECTED_SUFFIXES = NEVER_BLOCK_SUFFIXES.concat([
  'connect.facebook.net', 'accounts.google.com', 'apis.google.com', 'appleid.cdn-apple.com', 'appleid.apple.com',
  'login.microsoftonline.com', 'login.live.com',
  'intercom.io', 'intercomcdn.com', 'intercomassets.com', 'drift.com', 'driftt.com', 'crisp.chat', 'tawk.to',
  'zendesk.com', 'zdassets.com', 'zopim.com', 'livechatinc.com', 'livechat.com', 'freshchat.com', 'freshdesk.com',
  'helpscout.net', 'olark.com', 'gorgias.chat', 'tidio.com', 'tidio.co', 'kayako.com', 'front.com', 'collect.chat',
  'clickdesk.com', 'kustomerapp.com', 'chatflows.hubspot.com',
  'cookie-script.com', 'evidon.com', 'cmp.quantcast.com', 'quantcast.com/choice', 'google.com/recaptcha', 'gstatic.com/recaptcha',
  'widget.trustpilot.com', 'platform.twitter.com/widgets', 'syndication.twitter.com'
]);
const PROTECTED_HOSTS = PROTECTED_SUFFIXES.filter(s => !s.includes('/'));
const protectedHost = (h) => PROTECTED_HOSTS.some(s => h === s || h.endsWith('.' + s));
const esc = (s) => s.replace(/[.]/g, '\\.');
const PROTECTED_URL = new RegExp('(^|[|./*])(?:(?:' + PROTECTED_HOSTS.map(esc).join('|') + ')(?:[/^*:?]|$)|' +
  PROTECTED_SUFFIXES.filter(s => s.includes('/')).map(esc).join('|') + ')', 'i');

const MAX_HOSTS_PER_RULE = 1000;   // Chrome documents no limit for requestDomains; stay conservative
// Single URL-filter rules per list, most specific first. EasyPrivacy is no longer cut (was 9000 until 9.8).
const MAX_URLFILTER_RULES = { easylist: 14000, easyprivacy: Infinity, annoyances: 3000, malware: 2500 };
// Chrome guarantees 30,000 enabled static rules per extension; keep some headroom for the core ruleset to grow.
const STATIC_RULE_BUDGET = 29000;

// ───────────────────────── fetch ─────────────────────────
function download(url, dest) {
  return new Promise((resolve, reject) => {
    const get = (u, hops = 0) => https.get(u, { headers: { 'User-Agent': 'parasite-cloud-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
        return get(new URL(res.headers.location, u).toString(), hops + 1);
      }
      if (res.statusCode !== 200) return reject(new Error(`${u} -> HTTP ${res.statusCode}`));
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { fs.writeFileSync(dest, Buffer.concat(chunks)); resolve(); });
    }).on('error', reject);
    get(url);
  });
}

async function ensureLists(force) {
  fs.mkdirSync(CACHE, { recursive: true });
  for (const s of SOURCES) {
    const p = path.join(CACHE, s.file);
    if (force || !fs.existsSync(p)) {
      process.stdout.write(`downloading ${s.file} ... `);
      await download(s.url, p);
      console.log(`${(fs.statSync(p).size / 1024).toFixed(0)} KB`);
    }
  }
}

// ───────────────────────── parsing helpers ─────────────────────────
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/;
const DOMAIN_RE = HOST_RE;
const COSMETIC_MARK = /#[@?$%]?#|#\+js|\$\$/;

function validUrlFilter(p) {
  if (!p || p.length > 500) return false;
  if (!/^[\x21-\x7e]+$/.test(p)) return false;                 // printable ASCII, no spaces
  if (p.replace(/[*^|]/g, '').length < 3) return false;        // too generic
  const core = p.replace(/^\|\|?/, '').replace(/\|$/, '');
  if (core.includes('|')) return false;
  if (/^\|\|\*/.test(p)) return false;
  if (/\*\*/.test(p)) return false;
  return true;
}

function parseOptions(optStr) {
  const o = {
    include: new Set(), exclude: new Set(), thirdParty: null, important: false,
    matchCase: false, domains: [], notDomains: [], denyallow: [], ok: true, onlyIgnored: false,
    genericHide: false     // "@@||site^$generichide": generic cosmetic filters are off on that site
  };
  let sawIgnored = false;
  for (const raw of optStr.split(',')) {
    const opt = raw.trim();
    if (!opt) continue;
    const [kRaw, v] = opt.split(/=(.*)/s);
    const neg = kRaw.startsWith('~');
    const k = (neg ? kRaw.slice(1) : kRaw).toLowerCase();

    if (k === 'third-party' || k === '3p') { o.thirdParty = !neg; continue; }
    if (k === 'first-party' || k === '1p') { o.thirdParty = neg; continue; }
    if (k === 'important') { o.important = true; continue; }
    if (k === 'match-case') { o.matchCase = true; continue; }
    if (k === 'domain' || k === 'from') {
      for (const d of (v || '').split('|')) {
        if (!d) continue;
        const neg2 = d.startsWith('~');
        const dom = (neg2 ? d.slice(1) : d).toLowerCase();
        if (!DOMAIN_RE.test(dom)) { o.ok = false; }          // entity (google.*) / regex / junk
        else (neg2 ? o.notDomains : o.domains).push(dom);
      }
      continue;
    }
    if (k === 'denyallow') {
      for (const d of (v || '').split('|')) {
        const dom = d.toLowerCase();
        if (!DOMAIN_RE.test(dom)) o.ok = false; else o.denyallow.push(dom);
      }
      continue;
    }
    if (TYPE_MAP[k]) { (neg ? o.exclude : o.include).add(TYPE_MAP[k]); continue; }
    if (k === 'generichide' || k === 'ghide' || k === 'elemhide' || k === 'ehide') o.genericHide = true;
    if (IGNORED_TYPES.has(k)) { sawIgnored = true; continue; }
    o.ok = false;                                            // rewrite, redirect, csp, replace, removeparam, ...
  }
  if (sawIgnored && o.include.size === 0 && o.exclude.size === 0) o.onlyIgnored = true;
  return o;
}

function resolveTypes(o) {
  let types = o.include.size ? ALL_TYPES.filter(t => o.include.has(t)) : ALL_TYPES.slice();
  if (o.exclude.size) types = types.filter(t => !o.exclude.has(t));
  return types;
}

// ───────────────────────── conversion ─────────────────────────
function convert(lines, rsId, spec = {}) {
  const stats = { net: 0, cosmetic: 0, skipped: 0, hostMerged: 0, urlRules: 0, exceptions: 0, protected: 0 };
  const groups = new Map();          // merge key -> { rule skeleton, hosts:Set }
  const singles = [];
  const seen = new Set();
  const cosmeticSite = new Map();    // host -> Set(selectors)
  const genericSel = new Set();      // "##selector" (applies everywhere)
  const unhide = new Map();          // host -> Set(selectors)   "host#@#selector"
  const genericHideOff = new Set();  // hosts with "@@||host^$generichide"

  function addGroup(key, skeleton, host) {
    let g = groups.get(key);
    if (!g) { g = { skeleton, hosts: new Set() }; groups.set(key, g); }
    g.hosts.add(host);
  }

  for (let line of lines) {
    line = line.trim();
    if (!line || line[0] === '!' || line[0] === '[') continue;

    // ── cosmetic ──
    if (COSMETIC_MARK.test(line)) {
      stats.cosmetic++;
      const PROCEDURAL = /:-abp-|:has-text|:contains|:xpath|:matches-|:min-text|:nth-ancestor|:upward|:remove|:style|:watch-attr|:others/;
      const ex = line.match(/^([^#]+)#@#(.+)$/);
      if (ex && isSafeSelector(ex[2]) && !PROCEDURAL.test(ex[2])) {          // host#@#selector
        for (const d of ex[1].split(',')) {
          const dom = d.trim().toLowerCase();
          if (!dom || dom.startsWith('~') || !DOMAIN_RE.test(dom)) continue;
          if (!unhide.has(dom)) unhide.set(dom, new Set());
          unhide.get(dom).add(ex[2]);
        }
        continue;
      }
      const gm = line.match(/^##(.+)$/);
      if (gm) {                                                               // ##selector
        if (isSafeSelector(gm[1]) && !PROCEDURAL.test(gm[1]) && !gm[1].includes('\\')) genericSel.add(gm[1]);
        continue;
      }
      const m = line.match(/^([^#]*)##(.+)$/);
      if (m && m[1] && !/#@#/.test(line)) {
        const sel = m[2];
        if (/:-abp-|:has-text|:contains|:xpath|:matches-|:min-text|:nth-ancestor|:upward|:remove|:style|:watch-attr|:others|:not\(:/.test(sel)) continue;
        if (!isSafeSelector(sel)) continue;     // unbalanced brackets would void neighbouring CSS rules
        for (const d of m[1].split(',')) {
          const dom = d.trim().toLowerCase();
          if (!dom || dom.startsWith('~') || !DOMAIN_RE.test(dom)) continue;
          if (!cosmeticSite.has(dom)) cosmeticSite.set(dom, new Set());
          cosmeticSite.get(dom).add(sel);
        }
      }
      continue;
    }

    stats.net++;
    const isException = line.startsWith('@@');
    let body = isException ? line.slice(2) : line;

    // regex filters are skipped (RE2 budget is tiny)
    if (/^\/.*\/(\$.*)?$/.test(body)) { stats.skipped++; continue; }

    let pattern = body;
    let opts = null;
    const di = body.lastIndexOf('$');
    if (di !== -1) {
      const cand = body.slice(di + 1);
      if (/^[a-z0-9~_=|.,*:\-]+$/i.test(cand) && !cand.includes('/')) {
        pattern = body.slice(0, di);
        opts = parseOptions(cand);
      }
    }
    if (isException && opts && opts.genericHide) {
      const gh = pattern.match(/^\|\|([^/^*|]+)\^?$/);
      if (gh && HOST_RE.test(gh[1].toLowerCase())) genericHideOff.add(gh[1].toLowerCase());
      stats.skipped++;
      continue;
    }
    if (opts && (!opts.ok || opts.onlyIgnored)) { stats.skipped++; continue; }
    if (!opts) opts = parseOptions('');

    const types = resolveTypes(opts);
    if (types.length === 0) { stats.skipped++; continue; }

    // domain= with only exclusions is fine; includes that failed validation were rejected above
    const action = isException ? 'allow' : 'block';
    // block 1, exception 1 (allow wins ties with list blocks only), $important 2 (beats exceptions).
    // Curated rules.json blocks use priority >= 2, so list exceptions can never unblock them.
    const priority = isException ? 1 : (opts.important ? 2 : 1);
    if (isException) stats.exceptions++;

    pattern = pattern.replace(/\|$/, (m) => m);                // keep trailing | (valid in DNR)

    const cond = { resourceTypes: types };
    if (opts.thirdParty === true) cond.domainType = 'thirdParty';
    if (opts.thirdParty === false) cond.domainType = 'firstParty';
    if (opts.domains.length) cond.initiatorDomains = opts.domains.slice().sort();
    if (opts.notDomains.length) cond.excludedInitiatorDomains = opts.notDomains.slice().sort();
    if (opts.denyallow.length) cond.excludedRequestDomains = opts.denyallow.slice().sort();
    if (opts.matchCase) cond.isCaseSensitive = true;

    // ── plain host filter?  ||host^   ||host   ──
    const hm = pattern.match(/^\|\|([^/^*|]+)\^?$/);
    if (hm && HOST_RE.test(hm[1].toLowerCase()) && !opts.matchCase) {
      const host = hm[1].toLowerCase();
      if (spec.protect && action === 'block' && protectedHost(host)) { stats.protected++; continue; }
      if (spec.mainFrame) cond.resourceTypes = ['main_frame'].concat(cond.resourceTypes);
      const keyObj = { action, priority, cond };
      addGroup(JSON.stringify(keyObj), keyObj, host);
      stats.hostMerged++;
      continue;
    }

    // ── generic URL filter rule ──
    if (!validUrlFilter(pattern)) { stats.skipped++; continue; }
    if (spec.protect && action === 'block' && PROTECTED_URL.test(pattern)) { stats.protected++; continue; }
    if (spec.mainFrame) cond.resourceTypes = ['main_frame'].concat(cond.resourceTypes);
    const key = JSON.stringify([action, priority, pattern, cond]);
    if (seen.has(key)) continue;
    seen.add(key);
    singles.push({ action, priority, pattern, cond, category: spec.category });
  }

  for (const g of groups.values()) g.category = spec.category;
  return { groups, singles, cosmeticSite, genericSel, unhide, genericHideOff, stats };
}

// "! *** easylist:fanboy-addon/fanboy_social_general_hide.txt ***" marks where each source file starts
function pickSections(lines, keep, skip) {
  if (!keep && !skip) return lines;
  const out = [];
  let section = '';
  for (const line of lines) {
    const m = line.match(/^! \*\*\* [^:]+:(\S+) \*\*\*/);
    if (m) { section = m[1]; continue; }
    if (keep && !keep.test(section)) continue;
    if (skip && skip.test(section)) continue;
    out.push(line);
  }
  return out;
}

// CERT Polska: one domain per line; blocked everywhere (also as the page itself), subdomains included
function domainsToFilters(lines) {
  const out = [];
  for (const raw of lines) {
    const h = raw.trim().toLowerCase();
    if (h && HOST_RE.test(h)) out.push('||' + h + '^');
  }
  return out;
}

function buildRules(rsId, parsedList, mainCategory) {
  const pending = [];   // { priority, action, condition, cat }

  // merged host rules
  let hostCount = 0;
  for (const p of parsedList) {
    for (const { skeleton, hosts, category } of p.groups.values()) {
      const all = [...hosts].filter(h => skeleton.action !== 'block' || !neverBlockedHost(h)).sort();
      for (let i = 0; i < all.length; i += MAX_HOSTS_PER_RULE) {
        const chunk = all.slice(i, i + MAX_HOSTS_PER_RULE);
        hostCount += chunk.length;
        pending.push({
          priority: skeleton.priority, action: { type: skeleton.action },
          condition: { requestDomains: chunk, ...skeleton.cond }, cat: category || mainCategory
        });
      }
    }
  }
  const hostRules = pending.length;

  // single URL-filter rules, most specific first so the cap drops the weakest
  const singles = parsedList.flatMap(p => p.singles)
    .filter(s => !(s.action === 'block' && NEVER_BLOCK_URL.test(s.pattern)));
  const score = (s) => (s.action === 'allow' ? 1e6 : 0) + (s.cond.domainType === 'thirdParty' ? 5e5 : 0) +
    (s.pattern.startsWith('||') ? 2e5 : 0) + Math.min(s.pattern.replace(/[*^|]/g, '').length, 60);
  singles.sort((a, b) => score(b) - score(a));
  const cap = MAX_URLFILTER_RULES[rsId] || 0;
  const kept = singles.slice(0, cap);
  for (const s of kept) {
    pending.push({
      priority: s.priority, action: { type: s.action },
      condition: { urlFilter: s.pattern, ...s.cond, ...(s.cond.isCaseSensitive ? {} : { isCaseSensitive: false }) },
      cat: s.category || mainCategory
    });
  }

  // ALLOW rules get the lowest ids, so background.js can tell them from blocks
  // (getMatchedRules also reports allow rules, which must never be counted as blocks).
  // Blocks follow, grouped by statistics category: the main category first, then each other one,
  // so a list that mixes groups needs only a few id ranges in rulesets-info.json.
  const cats = [mainCategory, ...new Set(pending.map(r => r.cat).filter(c => c !== mainCategory))];
  const rank = (r) => (r.action.type === 'allow' ? -1 : cats.indexOf(r.cat));
  pending.sort((a, b) => rank(a) - rank(b));
  const rules = pending.map(({ cat, ...r }, i) => ({ id: i + 1, ...r }));
  const allowMax = pending.filter(r => r.action.type === 'allow').length;
  // [last id, category] per block range, only when the list has more than one category
  let ranges = null;
  if (cats.length > 1) {
    ranges = [];
    pending.forEach((r, i) => {
      if (r.action.type === 'allow') return;
      const last = ranges[ranges.length - 1];
      if (last && last[1] === r.cat) last[0] = i + 1; else ranges.push([i + 1, r.cat]);
    });
  }
  return { rules, hostRules, hostCount, urlRules: kept.length, droppedByCap: singles.length - kept.length, allowMax, ranges };
}

// ───────────────────────── cosmetic shards ─────────────────────────
function shardOf(host) {
  let h = 5381;
  for (let i = 0; i < host.length; i++) h = ((h << 5) + h + host.charCodeAt(i)) >>> 0;
  return h & 0xff;
}

// EasyList selectors under the host name, annoyance selectors under "a:" + host in the same shard
// (the background reads those only while the annoyances list is switched on)
function writeCosmetic(site, annoySite) {
  fs.rmSync(COSM, { recursive: true, force: true });
  fs.mkdirSync(COSM, { recursive: true });
  const shards = Array.from({ length: 256 }, () => ({}));
  let total = 0, annoyTotal = 0, annoyHosts = 0;
  for (const [host, sels] of site) {
    const arr = [...sels];
    total += arr.length;
    shards[shardOf(host)][host] = arr;
  }
  for (const [host, sels] of annoySite) {
    const main = site.get(host);
    const arr = [...sels].filter(x => !main || !main.has(x));
    if (!arr.length) continue;
    annoyTotal += arr.length; annoyHosts++;
    shards[shardOf(host)]['a:' + host] = arr;
  }
  shards.forEach((s, i) => fs.writeFileSync(path.join(COSM, i.toString(16).padStart(2, '0') + '.json'), JSON.stringify(s)));
  return { hosts: site.size, selectors: total, annoyHosts, annoySelectors: annoyTotal };
}

// ───────────────────────── generic cosmetic index ─────────────────────────
// "##.ad-banner" style filters apply to every site. Injecting 13k selectors everywhere is wasteful,
// so selectors that start with .class or #id are indexed by that token: the content script reports
// the classes / ids actually present on the page and only matching selectors are injected.
// Selectors without a class/id head (e.g. [data-ad-cls], AD-SLOT) go into the static generic CSS.
const HEAD_RE = /^([a-z][a-z0-9-]*)?([.#])([A-Za-z0-9_-]+)(.*)$/s;

function buildGenericIndex(selectors) {
  const idx = { c: {}, i: {} };
  const staticSel = [];
  let indexed = 0;
  for (const sel of selectors) {
    const m = sel.match(HEAD_RE);
    if (m && !/^[A-Za-z0-9_-]/.test(m[4])) {
      const bucket = m[2] === '.' ? idx.c : idx.i;
      (bucket[m[3]] = bucket[m[3]] || []).push(sel);
      indexed++;
    } else {
      staticSel.push(sel);
    }
  }
  return { idx, staticSel, indexed };
}

// ───────────────────────── main ─────────────────────────
function hostsToFilters(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^0\.0\.0\.0\s+([a-z0-9._-]+)\s*(?:#.*)?$/i);
    if (!m) continue;
    const h = m[1].toLowerCase();
    if (h === '0.0.0.0' || /^(localhost|local|broadcasthost|ip6-.*)(\..*)?$/.test(h)) continue;
    out.push('||' + h + '^$third-party');       // a hosts file blocks the whole domain; we only block third-party use
  }
  return out;
}

// hosts already blocked without any restriction by an earlier ruleset
function unrestrictedHosts(parsedList) {
  const set = new Set();
  for (const p of parsedList) {
    for (const { skeleton, hosts } of p.groups.values()) {
      const c = skeleton.cond;
      if (skeleton.action !== 'block' || c.initiatorDomains || c.excludedInitiatorDomains || c.excludedRequestDomains) continue;
      if (!ALL_TYPES.every(t => c.resourceTypes.includes(t))) continue;
      for (const h of hosts) set.add(h);
    }
  }
  return set;
}

(async () => {
  await ensureLists(process.argv.includes('--fetch'));
  fs.mkdirSync(OUT, { recursive: true });

  const info = [];
  // cosmetic groups: 'main' is always applied, 'annoyances' only while that list is switched on
  const newGroup = () => ({ site: new Map(), generic: new Set(), hideOff: new Set() });
  const cosm = { main: newGroup(), annoyances: newGroup() };
  const unhideAll = new Map();
  const genericHideOffAll = new Set();
  const covered = new Map();     // ruleset id -> Set(hosts blocked without restriction)

  for (const rs of RULESETS) {
    const parsed = rs.files.map((f) => {
      const spec = typeof f === 'string' ? { file: f } : f;
      let lines = fs.readFileSync(path.join(CACHE, spec.file), 'utf8').split(/\r?\n/);
      if (rs.hostsFormat) lines = hostsToFilters(lines.join('\n'));
      if (spec.format === 'domains') lines = domainsToFilters(lines);
      lines = pickSections(lines, spec.sections, spec.skipSections);
      // exceptions (@@, #@#) stay: dropping one could only make the other lists block or hide more
      if (spec.skipLine) lines = lines.filter(l => l.startsWith('@@') || l.includes('#@#') || !spec.skipLine.test(l));
      return convert(lines, rs.id, spec);
    });

    if (rs.dedupe) {                                          // drop hosts an earlier list already blocks
      const prior = new Set();
      for (const id of rs.dedupe) for (const h of covered.get(id) || []) prior.add(h);
      let removed = 0;
      for (const p of parsed) for (const g of p.groups.values()) for (const h of [...g.hosts]) {
        if (prior.has(h)) { g.hosts.delete(h); removed++; }
      }
      console.log(`${rs.id.padEnd(12)} dedupe: ${removed} hosts already covered by ${rs.dedupe.join(', ')}`);
    }
    covered.set(rs.id, unrestrictedHosts(parsed));

    const built = buildRules(rs.id, parsed, rs.category);
    fs.writeFileSync(path.join(OUT, rs.id + '.json'), JSON.stringify(built.rules));
    info.push({
      id: rs.id, path: `rulesets/${rs.id}.json`, short: rs.short, label: rs.label, category: rs.category,
      count: built.rules.length, allowMax: built.allowMax, ...(built.ranges ? { ranges: built.ranges } : {})
    });
    const agg = parsed.reduce((a, p) => { for (const k in p.stats) a[k] = (a[k] || 0) + p.stats[k]; return a; }, {});
    console.log(`${rs.id.padEnd(12)} rules=${String(built.rules.length).padStart(6)}  (host-rules ${built.hostRules} covering ${built.hostCount} hosts, url-rules ${built.urlRules}, dropped-by-cap ${built.droppedByCap})  net=${agg.net} skipped=${agg.skipped} exceptions=${agg.exceptions} protected=${agg.protected}`);

    if (rs.cosmetic) for (const p of parsed) {
      const g = cosm[rs.cosmetic];
      for (const [h, s] of p.cosmeticSite) {
        if (!g.site.has(h)) g.site.set(h, new Set());
        for (const x of s) g.site.get(h).add(x);
      }
      for (const s of p.genericSel) g.generic.add(s);
      for (const [h, s] of p.unhide) {
        if (!unhideAll.has(h)) unhideAll.set(h, new Set());
        for (const x of s) unhideAll.get(h).add(x);
      }
      for (const h of p.genericHideOff) (rs.cosmetic === 'main' ? genericHideOffAll : g.hideOff).add(h);
    }
  }
  fs.writeFileSync(path.join(ROOT, 'rulesets-info.json'), JSON.stringify(info, null, 1));

  // curated cosmetic filters: sites -> merged into the shards, generic -> cosmetic-generic.css
  const curated = JSON.parse(fs.readFileSync(path.join(ROOT, 'cosmetic-curated.json'), 'utf8'));
  const cosmeticSite = cosm.main.site;
  for (const [host, sels] of Object.entries(curated.sites)) {
    if (!cosmeticSite.has(host)) cosmeticSite.set(host, new Set());
    for (const x of sels) cosmeticSite.get(host).add(x);
  }

  // generic EasyList selectors: indexed (hit-based) or static
  const { idx, staticSel, indexed } = buildGenericIndex([...cosm.main.generic]);
  fs.writeFileSync(path.join(ROOT, 'cosmetic-generic-index.json'), JSON.stringify(idx));
  const meta = {
    generichide: [...genericHideOffAll].sort(),
    unhide: Object.fromEntries([...unhideAll].map(([h, s]) => [h, [...s]]))
  };
  fs.writeFileSync(path.join(ROOT, 'cosmetic-meta.json'), JSON.stringify(meta));

  // annoyances: only the hit-based index (a selector without a class / id head would have to be injected on
  // every page, so those are left out), plus the hosts where the list switches its generic filters off
  const curatedAll = new Set(curated.generic);
  const annoy = buildGenericIndex([...cosm.annoyances.generic].filter(s => !cosm.main.generic.has(s) && !curatedAll.has(s)));
  fs.writeFileSync(path.join(ROOT, 'cosmetic-annoyances-index.json'),
    JSON.stringify({ c: annoy.idx.c, i: annoy.idx.i, generichide: [...cosm.annoyances.hideOff].sort() }));
  console.log(`annoyances index: ${annoy.indexed} selectors (${annoy.staticSel.length} without class/id head left out), generichide hosts ${cosm.annoyances.hideOff.size}`);

  // one rule per selector: a single invalid selector would otherwise void a whole comma list
  const NL = String.fromCharCode(10);
  const staticAll = curated.generic.concat(staticSel);
  const css = '/* generated by build-lists.js from cosmetic-curated.json + EasyList - do not edit */' + NL +
    staticAll.map(sel => sel + '{display:none!important}').join(NL) + NL;
  fs.writeFileSync(path.join(ROOT, 'cosmetic-generic.css'), css);
  console.log(`cosmetic-generic.css selectors=${staticAll.length}  (curated ${curated.generic.length} + EasyList without class/id head ${staticSel.length})`);
  console.log(`generic index: ${indexed} selectors, ${Object.keys(idx.c).length} class tokens, ${Object.keys(idx.i).length} id tokens; generichide hosts ${meta.generichide.length}, unhide hosts ${Object.keys(meta.unhide).length}`);

  const c = writeCosmetic(cosmeticSite, cosm.annoyances.site);
  console.log(`cosmetic     hosts=${c.hosts} selectors=${c.selectors}, annoyances hosts=${c.annoyHosts} selectors=${c.annoySelectors}  (256 shards)`);

  const listTotal = info.reduce((a, r) => a + r.count, 0);
  const core = JSON.parse(fs.readFileSync(path.join(ROOT, 'rules.json'), 'utf8')).length;
  console.log(`total list rules: ${listTotal}; with the core ruleset (${core}): ${listTotal + core} of ${STATIC_RULE_BUDGET} allowed here (Chrome guarantees 30000)`);
  if (listTotal + core > STATIC_RULE_BUDGET) throw new Error('static rule budget exceeded: lower MAX_URLFILTER_RULES');
})().catch((e) => { console.error(e); process.exit(1); });
