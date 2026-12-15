/**
 * PARASITE CLOUD - FILTER LIST CONVERTER
 * EasyList / EasyPrivacy / Peter Lowe / URLhaus  ->  Chrome declarativeNetRequest rulesets
 * (+ site-specific cosmetic filters sharded for on-demand lookup)
 *
 * Usage:
 *   node tools/build-lists.js            # use lists-cache/ if present, download otherwise
 *   node tools/build-lists.js --fetch    # force re-download
 *
 * Output:
 *   rulesets/easylist.json  rulesets/easyprivacy.json  rulesets/malware.json
 *   rulesets-info.json      (id, path, category, label, count, priority order)
 *   cosmetic/*.json         (site-specific hide selectors, 256 shards by host hash)
 *
 * Key trick: every plain "||host^" filter is merged into ONE rule using requestDomains,
 * so tens of thousands of hosts cost a few dozen rules of Chrome's static-rule budget.
 *
 * Licences: see THIRD_PARTY_LISTS.md (EasyList/EasyPrivacy CC BY-SA 3.0 / GPLv3 dual,
 * Peter Lowe free use, URLhaus CC0). Lists with non-commercial or GPL-only terms are NOT used.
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
  { file: 'stevenblack.txt', url: 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts' }
];

// ruleset id -> which source files feed it
// hostsFormat: "0.0.0.0 domain" lines, converted to third-party-only host filters
// dedupe: hosts already blocked by these rulesets (unrestricted rules) are not repeated
const RULESETS = [
  { id: 'easylist',    short: 'EasyList',    label: 'EasyList + Peter Lowe (ads)',        category: 'ads',       files: ['easylist.txt', 'peterlowe.txt'], cosmetic: true },
  { id: 'easyprivacy', short: 'EasyPrivacy', label: 'EasyPrivacy (trackers)',             category: 'analytics', files: ['easyprivacy.txt'] },
  { id: 'malware',     short: 'URLhaus',     label: 'URLhaus (malware hosts)',            category: 'trackers',  files: ['urlhaus.txt'] },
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

const MAX_HOSTS_PER_RULE = 1000;   // Chrome documents no limit for requestDomains; stay conservative
const MAX_URLFILTER_RULES = { easylist: 14000, easyprivacy: 9000, malware: 2500 };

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
function convert(lines, rsId) {
  const stats = { net: 0, cosmetic: 0, skipped: 0, hostMerged: 0, urlRules: 0, exceptions: 0 };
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
      const keyObj = { action, priority, cond };
      addGroup(JSON.stringify(keyObj), keyObj, host);
      stats.hostMerged++;
      continue;
    }

    // ── generic URL filter rule ──
    if (!validUrlFilter(pattern)) { stats.skipped++; continue; }
    const key = JSON.stringify([action, priority, pattern, cond]);
    if (seen.has(key)) continue;
    seen.add(key);
    singles.push({ action, priority, pattern, cond });
  }

  return { groups, singles, cosmeticSite, genericSel, unhide, genericHideOff, stats };
}

function buildRules(rsId, parsedList) {
  const pending = [];   // { priority, action, condition }

  // merged host rules
  let hostCount = 0;
  for (const p of parsedList) {
    for (const { skeleton, hosts } of p.groups.values()) {
      const all = [...hosts].filter(h => skeleton.action !== 'block' || !neverBlockedHost(h)).sort();
      for (let i = 0; i < all.length; i += MAX_HOSTS_PER_RULE) {
        const chunk = all.slice(i, i + MAX_HOSTS_PER_RULE);
        hostCount += chunk.length;
        pending.push({
          priority: skeleton.priority, action: { type: skeleton.action },
          condition: { requestDomains: chunk, ...skeleton.cond }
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
      condition: { urlFilter: s.pattern, ...s.cond, ...(s.cond.isCaseSensitive ? {} : { isCaseSensitive: false }) }
    });
  }

  // ALLOW rules get the lowest ids, so background.js can tell them from blocks
  // (getMatchedRules also reports allow rules, which must never be counted as blocks).
  pending.sort((a, b) => (a.action.type === 'allow' ? 0 : 1) - (b.action.type === 'allow' ? 0 : 1));
  const rules = pending.map((r, i) => ({ id: i + 1, ...r }));
  const allowMax = rules.filter(r => r.action.type === 'allow').length;
  return { rules, hostRules, hostCount, urlRules: kept.length, droppedByCap: singles.length - kept.length, allowMax };
}

// ───────────────────────── cosmetic shards ─────────────────────────
function shardOf(host) {
  let h = 5381;
  for (let i = 0; i < host.length; i++) h = ((h << 5) + h + host.charCodeAt(i)) >>> 0;
  return h & 0xff;
}

function writeCosmetic(site) {
  fs.rmSync(COSM, { recursive: true, force: true });
  fs.mkdirSync(COSM, { recursive: true });
  const shards = Array.from({ length: 256 }, () => ({}));
  let total = 0;
  for (const [host, sels] of site) {
    const arr = [...sels];
    total += arr.length;
    shards[shardOf(host)][host] = arr;
  }
  shards.forEach((s, i) => fs.writeFileSync(path.join(COSM, i.toString(16).padStart(2, '0') + '.json'), JSON.stringify(s)));
  return { hosts: site.size, selectors: total };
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
      if (c.resourceTypes.length !== ALL_TYPES.length) continue;
      for (const h of hosts) set.add(h);
    }
  }
  return set;
}

(async () => {
  await ensureLists(process.argv.includes('--fetch'));
  fs.mkdirSync(OUT, { recursive: true });

  const info = [];
  const cosmeticSite = new Map();
  const genericAll = new Set();
  const unhideAll = new Map();
  const genericHideOffAll = new Set();
  const covered = new Map();     // ruleset id -> Set(hosts blocked without restriction)

  for (const rs of RULESETS) {
    const parsed = rs.files.map((f) => {
      let lines = fs.readFileSync(path.join(CACHE, f), 'utf8').split(/\r?\n/);
      if (rs.hostsFormat) lines = hostsToFilters(lines.join('\n'));
      return convert(lines, rs.id);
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

    const built = buildRules(rs.id, parsed);
    fs.writeFileSync(path.join(OUT, rs.id + '.json'), JSON.stringify(built.rules));
    info.push({
      id: rs.id, path: `rulesets/${rs.id}.json`, short: rs.short, label: rs.label, category: rs.category,
      count: built.rules.length, allowMax: built.allowMax
    });
    const agg = parsed.reduce((a, p) => { for (const k in p.stats) a[k] = (a[k] || 0) + p.stats[k]; return a; }, {});
    console.log(`${rs.id.padEnd(12)} rules=${String(built.rules.length).padStart(6)}  (host-rules ${built.hostRules} covering ${built.hostCount} hosts, url-rules ${built.urlRules}, dropped-by-cap ${built.droppedByCap})  net=${agg.net} skipped=${agg.skipped} exceptions=${agg.exceptions}`);

    if (rs.cosmetic) for (const p of parsed) {
      for (const [h, s] of p.cosmeticSite) {
        if (!cosmeticSite.has(h)) cosmeticSite.set(h, new Set());
        for (const x of s) cosmeticSite.get(h).add(x);
      }
      for (const s of p.genericSel) genericAll.add(s);
      for (const [h, s] of p.unhide) {
        if (!unhideAll.has(h)) unhideAll.set(h, new Set());
        for (const x of s) unhideAll.get(h).add(x);
      }
      for (const h of p.genericHideOff) genericHideOffAll.add(h);
    }
  }
  fs.writeFileSync(path.join(ROOT, 'rulesets-info.json'), JSON.stringify(info, null, 1));

  // curated cosmetic filters: sites -> merged into the shards, generic -> cosmetic-generic.css
  const curated = JSON.parse(fs.readFileSync(path.join(ROOT, 'cosmetic-curated.json'), 'utf8'));
  for (const [host, sels] of Object.entries(curated.sites)) {
    if (!cosmeticSite.has(host)) cosmeticSite.set(host, new Set());
    for (const x of sels) cosmeticSite.get(host).add(x);
  }

  // generic EasyList selectors: indexed (hit-based) or static
  const { idx, staticSel, indexed } = buildGenericIndex([...genericAll]);
  fs.writeFileSync(path.join(ROOT, 'cosmetic-generic-index.json'), JSON.stringify(idx));
  const meta = {
    generichide: [...genericHideOffAll].sort(),
    unhide: Object.fromEntries([...unhideAll].map(([h, s]) => [h, [...s]]))
  };
  fs.writeFileSync(path.join(ROOT, 'cosmetic-meta.json'), JSON.stringify(meta));

  // one rule per selector: a single invalid selector would otherwise void a whole comma list
  const NL = String.fromCharCode(10);
  const staticAll = curated.generic.concat(staticSel);
  const css = '/* generated by build-lists.js from cosmetic-curated.json + EasyList - do not edit */' + NL +
    staticAll.map(sel => sel + '{display:none!important}').join(NL) + NL;
  fs.writeFileSync(path.join(ROOT, 'cosmetic-generic.css'), css);
  console.log(`cosmetic-generic.css selectors=${staticAll.length}  (curated ${curated.generic.length} + EasyList without class/id head ${staticSel.length})`);
  console.log(`generic index: ${indexed} selectors, ${Object.keys(idx.c).length} class tokens, ${Object.keys(idx.i).length} id tokens; generichide hosts ${meta.generichide.length}, unhide hosts ${Object.keys(meta.unhide).length}`);

  const c = writeCosmetic(cosmeticSite);
  console.log(`cosmetic     hosts=${c.hosts} selectors=${c.selectors}  (256 shards)`);
  console.log('total list rules:', info.reduce((a, r) => a + r.count, 0));
})().catch((e) => { console.error(e); process.exit(1); });
