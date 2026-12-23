/**
 * PARASITE CLOUD - RULE BUILDER
 * rules.source.json (raw, hand-maintained)  ->  rules.json + rule-meta.json
 *
 * What it does:
 *   1. Anchors every host pattern: "*turn.com*" -> "||turn.com^"
 *      (stops substring false positives like return.com, read.amazon.com)
 *   2. Adds domainType:"thirdParty" so vendors' own sites/dashboards keep working
 *      (dedicated tracking endpoints of big platforms stay unrestricted)
 *   3. Drops rules that break sites (consent platforms, bot protection, support chats, content widgets)
 *   4. Widens resource types (media, websocket, other, ...) for the standard rules
 *   5. Replaces hard blocks of GA / GTM scripts with neutered stubs (no "ga is not defined")
 *   6. Removes duplicates, renumbers ids, emits rule-meta.json (id -> [category, host/path])
 *
 * Run:  node tools/build-rules.js
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { categorizeUrl } = require('../categories.js');

const SRC = path.join(ROOT, 'rules.source.json');
const OUT_RULES = path.join(ROOT, 'rules.json');
const OUT_META = path.join(ROOT, 'rule-meta.json');

// Curated rules sit one priority level above the imported lists, so that list exceptions
// (priority 1, allow wins ties) can never unblock them.
const PRIORITY_BOOST = 1;

const STANDARD_TYPES = ['script', 'image', 'xmlhttprequest', 'sub_frame', 'ping'];
const WIDE_TYPES = [
  'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'media', 'websocket', 'other'
];

// Host patterns removed on purpose (they broke sites or contradict other features)
const DROP = [
  // Consent platforms: let them load, cosmetic.js auto-rejects / hides them
  /onetrust|cookielaw|cookiebot|cookie-script|cookiepro|trustarc|truste\.com|privacy-mgmt|didomi|sourcepoint|consensu\.org|quantcast\.com\/choice|cmp\.quantcast|cmpv2\.quantcast|choice\.quantcast|osano|termly|usercentrics|iubenda|evidon/i,
  // Bot protection: blocking triggers "press & hold" / captcha loops
  /perimeterx|px-cdn|px-cloud|datadome|captcha-delivery|awswaf.com|challenges.cloudflare.com|arkoselabs|funcaptcha|geetest.com|incapsula.com|perfdrive.com|kasada.io/i,
  // Support chat widgets: people need them to reach a shop or a help desk, and a missing chat looks like a broken site.
  // (email.intercomcdn.com is an e-mail open pixel, not the widget: it stays blocked)
  /[*.](?:intercom\.io|(?<!email\.)intercomcdn\.com|intercomassets\.com|drift\.com|driftt\.com|crisp\.chat|tawk\.to|zendesk\.com\/embeddable|zopim\.com|livechatinc\.com|livechat\.com|freshchat\.com|helpscout\.net|olark\.com|gorgias\.chat|tidio\.com|tidio\.co|kayako\.com|front\.com|zdassets\.com|freshdesk\.com|collect\.chat|clickdesk\.com|kustomerapp\.com|chatflows\.hubspot\.com)/i,
  // Video-player ad SDK: ad requests are blocked anyway, blocking the SDK stalls players
  /imasdk\.googleapis\.com/i,
  // Content widgets (not tracking)
  /widget\.trustpilot\.com|platform\.twitter\.com\/widgets|syndication\.twitter\.com/i,
  // Typo in source list (eventbrite)
  /evenbrite/i
];

// Replaced by narrower rules below (blocking the whole SDK breaks "Login with Facebook")
const REPLACE = {
  '*connect.facebook.net*': '||connect.facebook.net/*/fbevents.js'
};

// Dedicated tracking hosts of big platforms: keep blocking even when the page is first-party
const FIRST_PARTY_EXEMPT = new Set([
  'amazon.com', 'facebook.com', 'instagram.com', 'youtube.com', 'googlevideo.com',
  'linkedin.com', 'pinterest.com', 'reddit.com', 'twitter.com', 'x.com', 't.co',
  'msn.com', 'yahoo.com', 'snapchat.com', 'tiktok.com', 'bing.com', 'microsoft.com'
]);
// ...except hosts that are real dashboards/apps
const NOT_EXEMPT_HOSTS = new Set([
  'ads.reddit.com', 'ads.microsoft.com', 'bingads.microsoft.com',
  'analytics.twitter.com', 'business.facebook.com'
]);

const PATH_END_ANCHOR = new Set(['facebook.com/tr', 'linkedin.com/px', 'pinterest.com/ct', 't.co/i']);

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov']);
function registrable(host) {
  const p = host.split('.');
  if (p.length <= 2) return host;
  if (p[p.length - 1].length === 2 && SECOND_LEVEL.has(p[p.length - 2])) return p.slice(-3).join('.');
  return p.slice(-2).join('.');
}

const NEUTER_STUBS = [
  { filter: '||google-analytics.com/analytics.js', stub: '/stubs/ga.js' },
  { filter: '||google-analytics.com/ga.js',        stub: '/stubs/ga-legacy.js' },
  { filter: '||googletagmanager.com/gtm.js',       stub: '/stubs/gtm.js' },
  { filter: '||googletagmanager.com/gtag/js',      stub: '/stubs/gtm.js' }
];

const EMAIL_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const source = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const report = { dropped: [], unconverted: [], deduped: 0 };

const out = [];
const meta = {};
const seen = new Set();
let nextId = 1;

function typesEqual(a, b) {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

function push(rule, category, label) {
  const key = JSON.stringify([rule.action, rule.condition.urlFilter || rule.condition.regexFilter, rule.condition.resourceTypes, rule.condition.domainType]);
  if (seen.has(key)) { report.deduped++; return; }
  seen.add(key);
  rule.id = nextId++;
  out.push(rule);
  meta[rule.id] = [category, label];
}

for (const r of source) {
  const raw = r.condition.urlFilter || r.condition.regexFilter;

  // --- regex rules (2): anchor them, keep types ---
  if (r.condition.regexFilter) {
    let rx = raw, label = raw;
    if (/googlevideo/.test(raw)) { rx = '^https?://([^/]+\\.)?googlevideo\\.com/.*ptracking'; label = 'googlevideo.com/ptracking'; }
    else if (/adformat/.test(raw)) { rx = '^https?://([^/]+\\.)?youtube\\.com/.*adformat'; label = 'youtube.com/adformat'; }
    push({
      id: 0, priority: r.priority + PRIORITY_BOOST, action: r.action,
      condition: { regexFilter: rx, resourceTypes: r.condition.resourceTypes }
    }, categorizeUrl(label), label);
    continue;
  }

  if (DROP.some(rx => rx.test(raw))) { report.dropped.push(raw); continue; }

  let filter;
  let label;
  let host;
  let hasPath = false;
  if (REPLACE[raw]) {
    filter = REPLACE[raw];
    const m = filter.match(/^\|\|([^/^]+)(\/.*)?$/);
    host = m[1]; label = host + (m[2] || ''); hasPath = true;
  } else {
    const s = raw.replace(/^\*+/, '').replace(/\*+$/, '');
    const m = s.match(/^([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(\/.*)?$/i);
    if (!m) {
      report.unconverted.push(raw);
      filter = raw; label = s; host = '';
    } else {
      host = m[1].toLowerCase();
      hasPath = !!m[2];
      filter = '||' + host + (m[2] ? m[2] : '^');
      label = host + (m[2] || '');
      // very short path prefixes must end at a boundary (/tr must not hit /trending)
      if (PATH_END_ANCHOR.has(label)) filter += '^';
    }
  }

  const condition = { urlFilter: filter, resourceTypes: r.condition.resourceTypes };
  if (typesEqual(r.condition.resourceTypes, STANDARD_TYPES)) condition.resourceTypes = WIDE_TYPES.slice();

  // first-party handling
  const exempt = host && FIRST_PARTY_EXEMPT.has(registrable(host)) && !NOT_EXEMPT_HOSTS.has(host)
    && (hasPath || host.split('.').length > registrable(host).split('.').length);
  if (!exempt) condition.domainType = 'thirdParty';

  push({ id: 0, priority: r.priority + PRIORITY_BOOST, action: r.action, condition }, categorizeUrl(label), label);
}

// --- neutered analytics stubs (priority above blocks) ---
for (const s of NEUTER_STUBS) {
  push({
    id: 0, priority: 4 + PRIORITY_BOOST,
    action: { type: 'redirect', redirect: { extensionPath: s.stub } },
    condition: { urlFilter: s.filter, resourceTypes: ['script'], domainType: 'thirdParty' }
  }, 'analytics', s.filter.replace(/^\|\|/, ''));
}

// --- tracking-parameter stripping (utm_*, fbclid, gclid, ...) on page navigations ---
// Chrome removes the params itself via queryTransform; the regexes only detect "has one of them".
// (Chrome limits compiled regex memory per rule, so detection is split over several short regexes.)
const TRACKING_PARAMS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_name',
  'utm_brand', 'utm_social', 'utm_social-type', 'utm_reader', 'utm_viz_id', 'utm_pubreferrer', 'utm_swu',
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid', 'ttclid',
  'li_fat_id', 'igshid', 'igsh', 'mibextid', 'mc_eid', 'mc_cid', '_hsenc', '_hsmi', '__hssc', '__hstc',
  '__hsfp', 'hsctatracking', 'mkt_tok', 'vero_id', 'vero_conv', 'oly_enc_id', 'oly_anon_id', '_openstat',
  'wickedid', 'rb_clickid', 'ef_id', 'epik', 'irclickid', 'sscid', '_gl',
  'piwik_campaign', 'piwik_kwd', 'pk_campaign', 'pk_kwd', 'pk_source', 'pk_medium'
];
for (let i = 0; i < TRACKING_PARAMS.length; i += 10) {
  const chunk = TRACKING_PARAMS.slice(i, i + 10);
  push({
    id: 0, priority: 2,
    action: { type: 'redirect', redirect: { transform: { queryTransform: { removeParams: TRACKING_PARAMS } } } },
    condition: {
      regexFilter: '^https?://[^#]*[?&](?:' + chunk.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')=',
      resourceTypes: ['main_frame', 'sub_frame']
    }
  }, 'trackers', 'tracking-params');
}

// Redirect rules that point to the 1x1 GIF keep working as-is (data: URL)
for (const r of out) {
  if (r.action.type === 'redirect' && r.action.redirect.url && r.action.redirect.url !== EMAIL_PIXEL) {
    console.warn('Unexpected redirect target on rule', r.id);
  }
}

fs.writeFileSync(OUT_RULES, JSON.stringify(out));
fs.writeFileSync(OUT_META, JSON.stringify(meta));

console.log(`source rules : ${source.length}`);
console.log(`output rules : ${out.length}  (blocks ${out.filter(r => r.action.type === 'block').length}, redirects ${out.filter(r => r.action.type === 'redirect').length})`);
console.log(`dropped      : ${report.dropped.length}`);
console.log(`deduped      : ${report.deduped}`);
console.log(`unconverted  : ${report.unconverted.length}`, report.unconverted);
console.log(`thirdParty   : ${out.filter(r => r.condition.domainType === 'thirdParty').length}`);
fs.writeFileSync(path.join(ROOT, 'build-rules.report.json'), JSON.stringify(report, null, 1));
