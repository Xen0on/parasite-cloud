/**
 * PARASITE CLOUD - COSMETIC FILTERS (page context + per-site selectors + promoted posts)
 *
 * Runs at document_start in the top frame. The generic hide rules are NOT here any more:
 * they live in cosmetic-generic.css, which the background registers dynamically (so it is
 * never injected on whitelisted sites or while protection is paused).
 *
 * This script:
 *   1. asks the background once whether protection is active on this page (shared through
 *      window.__pcContext so consent.js reuses the same answer),
 *   2. injects the per-site selectors (EasyList + curated) the background looked up for this host,
 *   3. hides promoted posts on the few sites that need text matching (X, Instagram, LinkedIn).
 */
(function () {
'use strict';
if (window.__parasiteCosmeticLoaded) return;
window.__parasiteCosmeticLoaded = true;

// ─── shared page context ───
const FALLBACK_CONTEXT = { active: true, whitelisted: false, selectors: [] };
window.__pcContext = new Promise((resolve) => {
  try {
    chrome.runtime.sendMessage({ action: 'get_page_context', hostname: location.hostname }, (res) => {
      if (chrome.runtime.lastError || !res || typeof res.active !== 'boolean') resolve(FALLBACK_CONTEXT);
      else resolve(res);
    });
  } catch (e) {
    resolve(FALLBACK_CONTEXT);
  }
});

// ─── per-site selectors ───
function injectSiteCss(selectors) {
  if (!selectors || selectors.length === 0) return;
  if (document.getElementById('parasite-site-css')) return;
  // Fallback only: normally the background injects this CSS with chrome.scripting.insertCSS
  // (CSP-proof, invisible to the page). insertRule per selector so one malformed selector
  // (e.g. an unbalanced bracket, which would swallow the next rule) cannot void the others.
  const style = document.createElement('style');
  style.id = 'parasite-site-css';
  (document.head || document.documentElement).appendChild(style);
  const sheet = style.sheet;
  if (!sheet) return;
  for (const s of selectors) {
    try { sheet.insertRule(`${s}{display:none!important}`, sheet.cssRules.length); } catch (e) { /* invalid selector */ }
  }
}

// ─── promoted posts (need text matching, CSS cannot do it) ───
const PROMOTED_TEXT_RULES = {
  'twitter.com': { container: 'article[data-testid="tweet"]', textMatch: /^(Promoted|Ad|Gesponsert|Sponsorisé|Promocionado|Promowane)$/i },
  'x.com':       { container: 'article[data-testid="tweet"]', textMatch: /^(Promoted|Ad|Gesponsert|Sponsorisé|Promocionado|Promowane)$/i },
  'instagram.com': { container: 'article', textMatch: /^(Sponsored|Gesponsert|Sponsorisé|Patrocinado|Sponsorowane)$/i },
  'linkedin.com':  { container: '.feed-shared-update-v2', textMatch: /^(Promoted|Gesponsert|Sponsorisé|Promocionado|Promowane)$/i }
};

function hidePromoted(rule) {
  for (const container of document.querySelectorAll(rule.container)) {
    if (container.hasAttribute('data-parasite-hidden')) continue;
    for (const span of container.querySelectorAll('span')) {
      if (rule.textMatch.test((span.textContent || '').trim())) {
        container.style.setProperty('display', 'none', 'important');
        container.setAttribute('data-parasite-hidden', 'true');
        break;
      }
    }
  }
}

function watchPromoted(rule) {
  let timer = null;
  const run = () => { timer = null; hidePromoted(rule); };
  const schedule = () => { if (!timer) timer = setTimeout(run, 400); };
  const start = () => {
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    schedule();
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
}

// ─── generic filters: report the classes / ids this page uses ───
// The background keeps the index of ~13k EasyList generic selectors and injects only those whose
// class / id occurs here. We send each token once, in debounced batches, with hard caps.
const GENERIC_MAX_TOKENS = 8000;   // per page
const GENERIC_BATCH = 1500;
const GENERIC_DELAY_MS = 250;
const GENERIC_MAX_PENDING = 20000;     // added subtrees waiting to be looked at
const GENERIC_SLICE_MS = 6;           // longest stretch of our own work on the page's main thread
const GENERIC_IDLE_TIMEOUT_MS = 200;   // ... and the longest we wait for the page to become idle

function startGenericReporting() {
  const seenC = new Set(), seenI = new Set();
  let qC = [], qI = [], timer = null, total = 0;
  let pending = [], cur = null, curIdx = 0, work = null, observer = null;

  const full = () => total >= GENERIC_MAX_TOKENS;

  function takeElement(el) {
    if (full()) return;
    const id = el.id;
    if (typeof id === 'string' && id && id.length <= 60 && !seenI.has(id)) { seenI.add(id); qI.push(id); total++; }
    const list = el.classList;
    if (list) for (const c of list) {
      if (c.length <= 60 && !seenC.has(c)) { seenC.add(c); qC.push(c); total++; }
    }
  }

  // Subtrees are walked in short slices while the page is idle, so a page that inserts thousands of
  // nodes at once (feeds, shop listings) never gets a long blocking task from us.
  const idle = typeof requestIdleCallback === 'function'
    ? (fn) => requestIdleCallback(fn, { timeout: GENERIC_IDLE_TIMEOUT_MS })
    : (fn) => setTimeout(fn, 30);
  const scheduleWork = () => { if (!work && (cur || pending.length)) work = idle(drain); };

  function drain() {
    work = null;
    const t0 = performance.now();
    const late = () => performance.now() - t0 > GENERIC_SLICE_MS;
    while (!full()) {
      if (!cur) {
        const node = pending.pop();
        if (!node) break;
        if (!node.isConnected) continue;             // inserted and removed again before we got to it
        takeElement(node);
        cur = node.querySelectorAll('[class],[id]');
        curIdx = 0;
      }
      while (curIdx < cur.length) {
        takeElement(cur[curIdx++]);
        if ((curIdx & 63) === 0 && late()) break;
      }
      if (curIdx >= cur.length) cur = null;
      if (late()) break;
    }
    if (full()) {                                    // cap reached: stop watching the page altogether
      pending = []; cur = null;
      if (observer) { observer.disconnect(); observer = null; }
    }
    schedule();
    scheduleWork();
  }

  function flush() {
    timer = null;
    while (qC.length || qI.length) {
      const classes = qC.splice(0, GENERIC_BATCH);
      const ids = qI.splice(0, Math.max(0, GENERIC_BATCH - classes.length));
      try { chrome.runtime.sendMessage({ action: 'generic_hits', classes, ids }, () => void chrome.runtime.lastError); }
      catch (e) { return; }
    }
  }
  // flush whatever is queued — also when this very batch hit the cap (the cap only stops *collecting*)
  const schedule = () => { if (!timer && (qC.length || qI.length)) timer = setTimeout(flush, GENERIC_DELAY_MS); };

  const begin = () => {
    pending.push(document.documentElement);
    drain();                                         // first slice right away: ads above the fold go first
    if (full()) return;
    observer = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'childList') {
          for (const n of m.addedNodes) if (n.nodeType === 1 && pending.length < GENERIC_MAX_PENDING) pending.push(n);
        } else if (m.target.nodeType === 1) {
          takeElement(m.target);
        }
      }
      schedule();
      scheduleWork();
    });
    observer.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'id']
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin, { once: true });
  else begin();
}

// ─── go ───
window.__pcContext.then((ctx) => {
  if (!ctx.active) return;
  injectSiteCss(ctx.selectors);
  startGenericReporting();
  const rule = PROMOTED_TEXT_RULES[location.hostname.replace(/^www\./, '')];
  if (rule) watchPromoted(rule);
});

})();
