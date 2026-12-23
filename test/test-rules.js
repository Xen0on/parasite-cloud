/**
 * Offline test of ALL rulesets (curated + imported lists) against a mini DNR engine
 * that mimics Chrome's semantics (priority, allow-wins-ties, requestDomains, initiatorDomains,
 * domainType, case-insensitive urlFilter, || and ^ anchors).
 *
 * Run: node test-rules.js
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const resources = manifest.declarative_net_request.rule_resources;
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'rule-meta.json'), 'utf8'));

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov']);
function registrable(h) {
  const p = h.split('.');
  if (p.length <= 2) return h;
  if (p[p.length - 1].length === 2 && SECOND_LEVEL.has(p[p.length - 2])) return p.slice(-3).join('.');
  return p.slice(-2).join('.');
}
function toRegex(f, caseSensitive) {
  let rx = '';
  let s = f;
  if (s.startsWith('||')) { rx += '^[a-z][a-z0-9+.-]*://([^/?#]*\\.)?'; s = s.slice(2); }
  else if (s.startsWith('|')) { rx += '^'; s = s.slice(1); }
  let end = false;
  if (s.endsWith('|')) { end = true; s = s.slice(0, -1); }
  for (const ch of s) {
    if (ch === '*') rx += '.*';
    else if (ch === '^') rx += '([^a-zA-Z0-9_.%-]|$)';
    else rx += ch.replace(/[.+?${}()|[\]\\]/g, '\\$&');
  }
  if (end) rx += '$';
  return new RegExp(rx, caseSensitive ? '' : 'i');
}
function hostMatches(set, host) {
  const parts = host.split('.');
  for (let i = 0; i < parts.length - 1; i++) if (set.has(parts.slice(i).join('.'))) return true;
  return false;
}

// ── load every ruleset ──
const compiled = [];
let total = 0;
for (const rs of resources) {
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, rs.path), 'utf8'));
  total += rules.length;
  for (const r of rules) {
    const c = r.condition;
    compiled.push({
      rs: rs.id, r,
      rx: c.regexFilter ? new RegExp(c.regexFilter) : (c.urlFilter ? toRegex(c.urlFilter, c.isCaseSensitive === true) : null),
      reqDom: c.requestDomains ? new Set(c.requestDomains) : null,
      exReqDom: c.excludedRequestDomains ? new Set(c.excludedRequestDomains) : null,
      iniDom: c.initiatorDomains ? new Set(c.initiatorDomains) : null,
      exIniDom: c.excludedInitiatorDomains ? new Set(c.excludedInitiatorDomains) : null,
      types: new Set(c.resourceTypes || [])
    });
  }
}

function decide(url, type, initiator) {
  const u = new URL(url);
  const host = u.hostname;
  const ini = initiator ? new URL(initiator).hostname : '';
  let best = null;
  for (const c of compiled) {
    const cond = c.r.condition;
    if (!c.types.has(type)) continue;
    if (cond.domainType) {
      const third = !!ini && registrable(host) !== registrable(ini);
      if (cond.domainType === 'thirdParty' && !third) continue;
      if (cond.domainType === 'firstParty' && third) continue;
    }
    if (c.reqDom && !hostMatches(c.reqDom, host)) continue;
    if (c.exReqDom && hostMatches(c.exReqDom, host)) continue;
    if (c.iniDom && !(ini && hostMatches(c.iniDom, ini))) continue;
    if (c.exIniDom && ini && hostMatches(c.exIniDom, ini)) continue;
    if (c.rx && !c.rx.test(url)) continue;
    const rank = c.r.priority * 10 + (c.r.action.type === 'allow' ? 5 : 0);   // allow wins ties
    if (!best || rank > best.rank) best = { rank, action: c.r.action.type, rs: c.rs, id: c.r.id, cond: JSON.stringify(cond).slice(0, 260) };
  }
  return best || { action: 'allow', rs: '-' };
}

const BLOCK = [
  // curated
  ['https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'script', 'https://news.example.com/'],
  ['https://www.google-analytics.com/collect?v=1', 'xmlhttprequest', 'https://shop.example.com/'],
  ['https://static.hotjar.com/c/hotjar-123.js', 'script', 'https://shop.example.com/'],
  ['https://connect.facebook.net/en_US/fbevents.js', 'script', 'https://shop.example.com/'],
  ['https://www.facebook.com/tr?id=1&ev=PageView', 'image', 'https://shop.example.com/'],
  ['https://www.facebook.com/tr?id=1&ev=PageView', 'image', 'https://www.facebook.com/'],
  ['https://fls-na.amazon.com/1/batch/1/OE', 'ping', 'https://www.amazon.com/'],
  ['https://events.reddit.com/v1', 'xmlhttprequest', 'https://www.reddit.com/'],
  ['https://cdn.taboola.com/libtrc/x/loader.js', 'script', 'https://news.example.com/'],
  ['https://coinhive.com/lib/coinhive.min.js', 'script', 'https://x.example.com/'],
  ['wss://ws.coinhive.com/proxy', 'websocket', 'https://x.example.com/'],
  ['https://tpc.googlesyndication.com/simgad/1', 'media', 'https://x.example.com/'],
  ['https://www.youtube.com/api/stats/ads?x=1', 'xmlhttprequest', 'https://www.youtube.com/'],
  ['https://t.co/i/adsct?x=1', 'image', 'https://example.com/'],
  ['https://bat.bing.com/bat.js', 'script', 'https://shop.example.com/'],
  // imported lists (things the curated list does not know)
  ['https://js-agent.newrelic.com/nr-spa-1.230.0.min.js', 'script', 'https://shop.example.com/'],
  ['https://cdn.heapanalytics.com/js/heap-123.js', 'script', 'https://shop.example.com/'],
  ['https://script.hotjar.com/modules.abc.js', 'script', 'https://shop.example.com/'],
  ['https://cdn.mxpnl.com/libs/mixpanel-2-latest.min.js', 'script', 'https://shop.example.com/'],
  ['https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'script', 'https://blog.example.com/'],
  ['https://ads.pubmatic.com/AdServer/js/pwt/1/x.js', 'script', 'https://blog.example.com/'],
  ['https://sb.scorecardresearch.com/b?c1=2', 'image', 'https://news.example.com/'],
  ['https://px.moatads.com/pixel.gif', 'image', 'https://news.example.com/'],
  ['https://www.googleadservices.com/pagead/conversion/123/', 'image', 'https://shop.example.com/'],
  // EasyPrivacy in full (these were cut by the old 9000-rule cap)
  ['https://cdn.example.org/libs/rrweb.js', 'script', 'https://shop.example.com/'],
  ['https://mail.example.net/p1x1.gif', 'image', 'https://news.example.com/'],
  // EasyList Polish
  ['https://ad.ipolska.pl/ad?x=1', 'script', 'https://wiadomosci.example.pl/'],
  ['https://partnerzyapi.ceneo.pl/External/ap.js', 'script', 'https://blog.example.pl/'],
  // Fanboy's Annoyances: social buttons, push-notification prompts, newsletter widgets
  ['https://www.facebook.com/plugins/like.php?href=https%3A%2F%2Fnews.example.com', 'sub_frame', 'https://news.example.com/'],
  ['https://assets.pinterest.com/js/pinit.js', 'script', 'https://blog.example.com/'],
  ['https://platform.linkedin.com/badges/js/profile.js', 'script', 'https://blog.example.com/'],
  ['https://cdn.pushwoosh.com/webpush/v3/pushwoosh-web-notifications.js', 'script', 'https://news.example.com/']
];

const ALLOW = [
  ['https://read.amazon.com/kindle-library', 'xmlhttprequest', 'https://read.amazon.com/'],
  ['https://download.amazon.com/x.js', 'script', 'https://www.amazon.com/'],
  ['https://www.return.com/app.js', 'script', 'https://shop.example.com/'],
  ['https://www.socialmedia.net/x.js', 'script', 'https://shop.example.com/'],
  ['https://connect.facebook.net/en_US/sdk.js', 'script', 'https://shop.example.com/'],
  ['https://www.facebook.com/trending/', 'xmlhttprequest', 'https://www.facebook.com/'],
  ['https://imasdk.googleapis.com/js/sdkloader/ima3.js', 'script', 'https://news.example.com/'],
  ['https://cdn.cookielaw.org/scripttemplates/otSDKStub.js', 'script', 'https://news.example.com/'],
  ['https://client.px-cloud.net/x/main.min.js', 'script', 'https://www.walmart.com/'],
  // support chat widgets load (a missing chat looks like a broken site)
  ['https://widget.intercom.io/widget/abc123', 'script', 'https://shop.example.com/'],
  ['https://embed.tawk.to/5f1/default', 'script', 'https://shop.example.com/'],
  ['https://client.crisp.chat/l.js', 'script', 'https://shop.example.com/'],
  ['https://static.zdassets.com/ekr/snippet.js', 'script', 'https://shop.example.com/'],
  ['https://cdn.livechatinc.com/tracking.js', 'script', 'https://shop.example.com/'],
  ['https://app.hubspot.com/api/x', 'xmlhttprequest', 'https://app.hubspot.com/'],
  ['https://sentry.io/api/0/projects/', 'xmlhttprequest', 'https://sentry.io/'],
  // everyday web — must never be blocked by the big lists
  ['https://www.google.com/search?q=a', 'xmlhttprequest', 'https://www.google.com/'],
  ['https://www.google.com/recaptcha/api.js', 'script', 'https://shop.example.com/'],
  ['https://www.gstatic.com/recaptcha/releases/x/recaptcha__en.js', 'script', 'https://shop.example.com/'],
  ['https://js.stripe.com/v3/', 'script', 'https://shop.example.com/'],
  ['https://www.paypal.com/sdk/js', 'script', 'https://shop.example.com/'],
  ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'script', 'https://shop.example.com/'],
  ['https://hcaptcha.com/1/api.js', 'script', 'https://shop.example.com/'],
  ['https://fonts.googleapis.com/css2?family=Inter', 'stylesheet', 'https://shop.example.com/'],
  ['https://fonts.gstatic.com/s/inter/v1/x.woff2', 'font', 'https://shop.example.com/'],
  ['https://cdn.jsdelivr.net/npm/vue', 'script', 'https://shop.example.com/'],
  ['https://cdnjs.cloudflare.com/ajax/libs/jquery/3.7.1/jquery.min.js', 'script', 'https://shop.example.com/'],
  ['https://unpkg.com/react@18/umd/react.production.min.js', 'script', 'https://shop.example.com/'],
  ['https://code.jquery.com/jquery-3.7.1.min.js', 'script', 'https://shop.example.com/'],
  ['https://ajax.googleapis.com/ajax/libs/jquery/3.6.0/jquery.min.js', 'script', 'https://shop.example.com/'],
  ['https://player.vimeo.com/video/1', 'sub_frame', 'https://shop.example.com/'],
  ['https://www.youtube.com/embed/abc', 'sub_frame', 'https://shop.example.com/'],
  ['https://www.youtube.com/s/player/x/base.js', 'script', 'https://www.youtube.com/'],
  ['https://i.ytimg.com/vi/abc/hqdefault.jpg', 'image', 'https://www.youtube.com/'],
  ['https://github.githubassets.com/assets/x.js', 'script', 'https://github.com/'],
  ['https://avatars.githubusercontent.com/u/1', 'image', 'https://github.com/'],
  ['https://upload.wikimedia.org/wikipedia/commons/a/ab/x.png', 'image', 'https://en.wikipedia.org/'],
  ['https://en.wikipedia.org/w/load.php?modules=startup', 'script', 'https://en.wikipedia.org/'],
  ['https://static.xx.fbcdn.net/rsrc.php/v3/x.js', 'script', 'https://www.facebook.com/'],
  ['https://abs.twimg.com/responsive-web/client-web/main.js', 'script', 'https://twitter.com/'],
  ['https://www.redditstatic.com/desktop2x/chunk.js', 'script', 'https://www.reddit.com/'],
  ['https://m.media-amazon.com/images/I/x.jpg', 'image', 'https://www.amazon.com/'],
  ['https://images-na.ssl-images-amazon.com/images/I/x.jpg', 'image', 'https://www.amazon.com/'],
  ['https://assets.nflxext.com/ffe/siteui/x.js', 'script', 'https://www.netflix.com/'],
  ['https://open.spotifycdn.com/cdn/x.js', 'script', 'https://open.spotify.com/'],
  ['https://static.twitchcdn.net/assets/x.js', 'script', 'https://www.twitch.tv/'],
  ['https://www.gravatar.com/avatar/abc', 'image', 'https://blog.example.com/'],
  ['https://maps.googleapis.com/maps/api/js?key=x', 'script', 'https://shop.example.com/'],
  ['https://api.mapbox.com/styles/v1/x', 'xmlhttprequest', 'https://shop.example.com/'],
  ['https://www.bbc.co.uk/news', 'xmlhttprequest', 'https://www.bbc.co.uk/'],
  ['https://cdn.shopify.com/s/files/1/x.js', 'script', 'https://store.example.com/'],
  ['https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'sub_frame', 'https://www.office.com/'],
  ['https://accounts.google.com/gsi/client', 'script', 'https://shop.example.com/'],
  ['https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js', 'script', 'https://shop.example.com/'],
  ['https://www.onet.pl/', 'xmlhttprequest', 'https://www.onet.pl/'],
  ['https://allegro.pl/listing?string=x', 'xmlhttprequest', 'https://allegro.pl/'],
  ['https://static.allegrostatic.com/x.js', 'script', 'https://allegro.pl/'],
  ['https://www.wp.pl/', 'xmlhttprequest', 'https://www.wp.pl/'],
  // logins next to the social-button filters of the annoyances list
  ['https://connect.facebook.net/pl_PL/sdk.js#xfbml=1', 'script', 'https://news.example.com/'],
  ['https://www.facebook.com/v19.0/dialog/oauth?client_id=1', 'main_frame', ''],
  ['https://www.facebook.com/v19.0/plugins/login_button.php?app_id=1', 'sub_frame', 'https://shop.example.com/'],
  ['https://accounts.google.com/gsi/button?theme=outline', 'sub_frame', 'https://shop.example.com/'],
  ['https://accounts.google.com/o/oauth2/v2/auth?client_id=1', 'main_frame', ''],
  ['https://apis.google.com/js/platform.js', 'script', 'https://shop.example.com/'],
  // support chats: the annoyances list blocks their notification sounds; we leave chats alone entirely
  ['https://js.intercomcdn.com/audio/notification.mp3', 'media', 'https://shop.example.com/'],
  ['https://embed.tawk.to/_s/v4/app/x/audio/chat_sound.mp3', 'media', 'https://shop.example.com/'],
  ['https://client.crisp.chat/static/sounds/notification.mp3', 'media', 'https://shop.example.com/'],
  ['https://cdn.livechatinc.com/widget/static/media/sound.mp3', 'media', 'https://shop.example.com/'],
  // consent platforms (cookie sections of the annoyances list are not used) and embedded posts
  ['https://consent.cookiebot.com/uc.js', 'script', 'https://shop.example.com/'],
  ['https://cmp.wp.pl/cmp.js', 'script', 'https://www.wp.pl/'],
  ['https://platform.twitter.com/widgets.js', 'script', 'https://news.example.com/'],
  ['https://platform.twitter.com/embed/Tweet.html?id=1', 'sub_frame', 'https://news.example.com/'],
  // the CERT list blocks pages, but never ordinary Polish sites
  ['https://www.pkobp.pl/', 'main_frame', ''],
  ['https://www.mbank.pl/indywidualny/', 'main_frame', ''],
  ['https://allegro.pl/', 'main_frame', ''],
  ['https://www.olx.pl/', 'main_frame', ''],
  ['https://inpost.pl/', 'main_frame', ''],
  ['https://www.gov.pl/', 'main_frame', '']
];

const REDIRECT = [
  ['https://www.google-analytics.com/analytics.js', 'script', 'https://shop.example.com/'],
  ['https://www.googletagmanager.com/gtm.js?id=GTM-X', 'script', 'https://shop.example.com/'],
  ['https://www.googletagmanager.com/gtag/js?id=G-X', 'script', 'https://shop.example.com/'],
  ['https://ssl.google-analytics.com/ga.js', 'script', 'https://shop.example.com/']
];

let fail = 0;
function check(list, expect) {
  for (const [u, t, i] of list) {
    const d = decide(u, t, i);
    const ok = d.action === expect;
    if (!ok) fail++;
    if (!ok || process.argv.includes('-v')) {
      console.log(`${ok ? 'PASS' : 'FAIL'}  want ${expect.padEnd(8)} got ${d.action.padEnd(8)} [${d.rs}] ${t.padEnd(14)} ${u}  (from ${i})`);
      if (!ok && d.id) console.log(`        decided by ${d.rs}#${d.id}: ${d.cond}`);
    }
  }
  console.log(`${expect.padEnd(8)}: ${list.length} cases checked`);
}
// CERT Polska warning list (part of the "malware" ruleset): entries change daily, so take a few from the build
const certRule = JSON.parse(fs.readFileSync(path.join(ROOT, 'rulesets', 'malware.json'), 'utf8'))
  .find(r => r.condition.requestDomains && r.condition.resourceTypes.includes('main_frame'));
const certHosts = certRule ? [certRule.condition.requestDomains[0], certRule.condition.requestDomains[500]] : ['cert-rule.missing'];
for (const h of certHosts) {
  BLOCK.push(['https://' + h + '/logowanie', 'main_frame', '']);
  BLOCK.push(['https://' + h + '/x.js', 'script', 'https://' + h + '/']);
}
check(BLOCK, 'block');
check(ALLOW, 'allow');
check(REDIRECT, 'redirect');

// ── structural / Chrome-validity checks ──
const problems = [];
const ASCII = /^[\x21-\x7e]+$/;
const typesOk = new Set(['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other']);
let totalRules = 0;
for (const rs of resources) {
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, rs.path), 'utf8'));
  totalRules += rules.length;
  const ids = new Set();
  for (const r of rules) {
    const c = r.condition;
    const bad = (m) => { if (problems.length < 25) problems.push(`${rs.id}#${r.id}: ${m}`); else problems.push(null); };
    if (ids.has(r.id)) bad('duplicate id'); ids.add(r.id);
    if (!(r.priority >= 1)) bad('priority');
    if (!['block', 'allow', 'redirect', 'modifyHeaders', 'upgradeScheme', 'allowAllRequests'].includes(r.action.type)) bad('action');
    if (c.urlFilter !== undefined) {
      const f = c.urlFilter;
      if (!f || !ASCII.test(f)) bad('urlFilter ascii/empty: ' + f);
      if (/^\|\|\*/.test(f)) bad('urlFilter starts with ||*: ' + f);
      if (f.replace(/^\|\|?/, '').replace(/\|$/, '').includes('|')) bad('urlFilter inner |: ' + f);
    }
    if (c.requestDomains && (!c.requestDomains.length || c.requestDomains.some(d => !/^[a-z0-9.-]+$/.test(d)))) bad('requestDomains');
    if (c.initiatorDomains && !c.initiatorDomains.length) bad('empty initiatorDomains');
    if (c.resourceTypes && (!c.resourceTypes.length || c.resourceTypes.some(t => !typesOk.has(t)))) bad('resourceTypes');
    if (c.resourceTypes && c.excludedResourceTypes) bad('both resource type lists');
    if (r.action.type === 'redirect' && !(r.action.redirect && (r.action.redirect.url || r.action.redirect.extensionPath || r.action.redirect.transform))) bad('redirect target');
  }
}
if (problems.length) { fail += problems.filter(Boolean).length; console.log('FAIL validity:\n  ' + problems.filter(Boolean).join('\n  ')); }

const curated = JSON.parse(fs.readFileSync(path.join(ROOT, 'rules.json'), 'utf8'));
const missingMeta = curated.filter(r => !meta[r.id]);
if (missingMeta.length) { fail++; console.log('FAIL curated rules without meta:', missingMeta.length); }
const minCuratedPriority = Math.min(...curated.map(r => r.priority));
if (minCuratedPriority < 2) { fail++; console.log('FAIL curated rule with priority < 2 (list exceptions could unblock it)'); }
if (totalRules > 28000) { fail++; console.log(`FAIL ${totalRules} static rules; Chrome guarantees only 30,000 per extension (keep headroom)`); }

console.log(`\nrulesets=${resources.length}  rules=${totalRules}  ${fail ? fail + ' FAILED' : 'ALL OK'}`);
process.exit(fail ? 1 : 0);
