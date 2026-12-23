/**
 * PARASITE CLOUD - TOOLBAR POPUP DASHBOARD
 * Green "Frutiger Aero" / Winamp-style player view + details & tools (popup.html)
 */
(function() {
'use strict';

// ─── DOM REFS ───
const card = document.getElementById('pc-card');
const blockedDisplay = document.getElementById('pc-blocked-display');
const sessionVal = document.getElementById('val-session-blocked');
const threatEmoji = document.getElementById('pc-threat-emoji');
const threatLabel = document.getElementById('pc-threat-label');
const statusEl = document.getElementById('pc-quick-status');
const ledEl = document.getElementById('pc-led');
const qsText = document.getElementById('qs-text');
const protectBtn = document.getElementById('pc-protect-btn');
const siteToggleBtn = document.getElementById('pc-site-toggle');
const detailsBtn = document.getElementById('pc-details-btn');
const flipBackBtn = document.getElementById('pc-flip-back-btn');
const resetBtn = document.getElementById('btn-reset');
const pickerBtn = document.getElementById('btn-picker');
const pauseBtn = document.getElementById('btn-pause');
const listsBox = document.getElementById('lists-box');
const rulesBox = document.getElementById('user-rules-box');
const rulesActions = document.getElementById('rules-actions');
const rulesHint = document.getElementById('rules-hint');
const clearRulesBtn = document.getElementById('btn-clear-rules');
const fpSwitch = document.getElementById('fp-switch');
const fpNote = document.getElementById('fp-note');
const fpRow = document.getElementById('fp-row');
const fpHint = document.getElementById('fp-hint');

// Back side category values
const catEls = {
  ads: document.getElementById('val-ads'),
  trackers: document.getElementById('val-trackers'),
  recorders: document.getElementById('val-recorders'),
  popups: document.getElementById('val-popups'),
  miners: document.getElementById('val-miners'),
  fingerprint: document.getElementById('val-fingerprint'),
  social: document.getElementById('val-social')
};

const CAT_KEYS = ['ads', 'trackers', 'recorders', 'popups', 'miners', 'fingerprint', 'social'];

// Button label lives in its own span (the icon is a CSS mask next to it)
function setLabel(btn, text) {
  const l = btn.querySelector('.lbl');
  (l || btn).textContent = text;
}
function setIcon(btn, cls) {
  const i = btn.querySelector('.ico');
  if (i) i.className = 'ico ' + cls;
}
// kind: ok | paused | white | warn   (drives the LED in the title bar and the dot in the status line)
function setStatus(kind, text) {
  statusEl.dataset.kind = kind;
  ledEl.dataset.kind = kind;
  qsText.textContent = text;
}
// Spectrum bars (front) and slider fills (details) are proportional to the biggest category
function renderBars(values) {
  const max = Math.max(1, ...CAT_KEYS.map(k => values[k] || 0));
  for (const k of CAT_KEYS) {
    const frac = (values[k] || 0) / max;
    const bar = document.querySelector('.vb[data-k="' + k + '"]');
    if (bar) bar.style.setProperty('--h', Math.max(0.05, frac).toFixed(3));
    const fill = document.querySelector('.cat-bar[data-k="' + k + '"]');
    if (fill) fill.style.setProperty('--p', frac.toFixed(3));
  }
}

// Indicator lamps: NETWORK / COSMETIC follow protection + whitelist, FINGERPRINT also the per-site switch
let fpOn = true;
function updateIndicators() {
  const active = isProtectionEnabled && !isWhitelisted;
  document.getElementById('ind-net').classList.toggle('on', active);
  document.getElementById('ind-cos').classList.toggle('on', active);
  document.getElementById('ind-fp').classList.toggle('on', active && fpOn);
}

let isProtectionEnabled = true;
let isWhitelisted = false;
let currentDomain = '';
let activeTabId = null;
let lastDomain = '';
let resumeAt = 0;          // epoch ms when a "pause for 1 h" ends, 0 = none
let siteBlocked = 0;

// ─── THREAT LEVEL ───
function getThreatLevel(count) {
  if (count === 0)  return { emoji: '🟢', label: 'CLEAN',          color: '#00ff88' };
  if (count <= 3)   return { emoji: '🟡', label: 'LOW RISK',       color: '#ffee00' };
  if (count <= 10)  return { emoji: '🟠', label: 'MODERATE',       color: '#ff8800' };
  return              { emoji: '🔴', label: 'HIGH RISK',      color: '#ff4a63' };
}

// ─── LOAD STATS ───
function loadStats() {
  chrome.runtime.sendMessage({ action: 'get_stats' }, (response) => {
    if (chrome.runtime.lastError || !response?.stats) return;
    const s = response.stats;
    const total = s.totalBlocked || 0;
    sessionVal.textContent = total;
    catEls.ads.textContent = s.adsBlocked || 0;
    catEls.trackers.textContent = s.trackersBlocked || 0;
    catEls.recorders.textContent = s.recordersBlocked || 0;
    catEls.popups.textContent = s.popupsBlocked || 0;
    catEls.miners.textContent = s.minersBlocked || 0;
    catEls.fingerprint.textContent = s.fingerprintersBlocked || 0;
    catEls.social.textContent = s.socialBlocked || 0;
    renderBars({
      ads: s.adsBlocked, trackers: s.trackersBlocked, recorders: s.recordersBlocked, popups: s.popupsBlocked,
      miners: s.minersBlocked, fingerprint: s.fingerprintersBlocked, social: s.socialBlocked
    });
  });
}

// ─── SYNC MATCHED RULES (once, on open) ───
// getMatchedRules() is rate-limited to 20 calls / 10 min, but calls made from a user
// gesture (opening the popup) are exempt — so we take exactly one snapshot here and
// hand it to the background, which de-duplicates it against what it already counted.
async function syncMatchedRules(tabId) {
  try {
    const result = await chrome.declarativeNetRequest.getMatchedRules({ tabId });
    const infos = (result.rulesMatchedInfo || []).map(m => ({
      ruleId: m.rule.ruleId, rulesetId: m.rule.rulesetId, timeStamp: m.timeStamp
    }));
    if (infos.length === 0) return;
    await chrome.runtime.sendMessage({ action: 'report_tab_matches', tabId, infos });
  } catch (e) {
    // restricted page (chrome://, web store) or quota — keep whatever we already have
  }
}

// ─── LOAD SITE STATUS ───
function loadSiteStatus() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs[0]) return;
    activeTabId = tabs[0].id;
    if (!tabs[0].url) return;                    // browser page (chrome://...): no address without the "tabs" permission
    try {
      currentDomain = new URL(tabs[0].url).hostname.replace(/^www\./, '');
    } catch (e) { return; }
    if (currentDomain !== lastDomain) {          // another site: refresh what is shown for it
      lastDomain = currentDomain;
      showReloadHint(false);
      if (card.classList.contains('flipped')) loadRules();
    }

    chrome.runtime.sendMessage({
      action: 'get_site_status',
      domain: currentDomain
    }, (response) => {
      if (chrome.runtime.lastError || !response) return;
      isWhitelisted = response.isWhitelisted;
      updateWhitelistUI();
      renderFingerprint(response.fp);

      // Site-specific stats
      if (response.siteStats) {
        siteBlocked = response.siteStats.total || 0;
      } else {
        siteBlocked = 0;
      }
      blockedDisplay.textContent = siteBlocked;

      // Threat level
      const threat = getThreatLevel(siteBlocked);
      threatEmoji.textContent = threat.emoji;
      threatLabel.textContent = threat.label;
      threatLabel.style.color = threat.color;
    });
  });
}

// ─── LOAD PROTECTION STATE ───
function loadProtectionState() {
  chrome.runtime.sendMessage({ action: 'get_protection_state' }, (response) => {
    if (chrome.runtime.lastError || !response) return;
    isProtectionEnabled = response.enabled;
    resumeAt = response.resumeAt || 0;
    updateProtectionUI();
  });
}

// ─── UI UPDATES ───
function minutesLeft() { return Math.max(1, Math.ceil((resumeAt - Date.now()) / 60000)); }

function updateProtectionUI() {
  if (isProtectionEnabled) {
    setLabel(protectBtn, 'Protection ON');
    protectBtn.classList.add('active');
    protectBtn.classList.remove('paused');
    if (isWhitelisted) setStatus('white', `${currentDomain} — Whitelisted`);
    else setStatus('ok', 'Protection active');
    setLabel(pauseBtn, 'Pause 1h');
    setIcon(pauseBtn, 'i-pause');
    pauseBtn.classList.remove('active-state');
  } else {
    setLabel(protectBtn, 'Protection OFF');
    protectBtn.classList.add('paused');
    protectBtn.classList.remove('active');
    setStatus('paused', resumeAt ? `Paused — back in ${minutesLeft()} min` : 'Protection paused');
    setLabel(pauseBtn, resumeAt ? `Resume (${minutesLeft()} min)` : 'Resume');
    setIcon(pauseBtn, 'i-play');
    pauseBtn.classList.add('active-state');
  }
  updateIndicators();
}

function updateWhitelistUI() {
  if (isWhitelisted) {
    setLabel(siteToggleBtn, 'Whitelisted — click to remove');
    siteToggleBtn.classList.add('whitelisted');
    setStatus('white', `${currentDomain} — Whitelisted`);
  } else {
    setLabel(siteToggleBtn, 'Whitelist this site');
    siteToggleBtn.classList.remove('whitelisted');
    if (isProtectionEnabled) setStatus('ok', 'Protection active');
  }
  updateIndicators();
}

// ─── EVENT HANDLERS ───

// Protection toggle
protectBtn.addEventListener('click', () => {
  const newState = !isProtectionEnabled;
  chrome.runtime.sendMessage({ action: 'toggle_protection', enabled: newState }, () => {
    if (chrome.runtime.lastError) return;
    isProtectionEnabled = newState;
    resumeAt = 0;                 // a manual choice replaces a running "pause for 1 h"
    updateProtectionUI();
  });
});

// Pause for one hour / resume
pauseBtn.addEventListener('click', () => {
  if (isProtectionEnabled) {
    chrome.runtime.sendMessage({ action: 'pause_for', minutes: 60 }, (res) => {
      if (chrome.runtime.lastError || !res || !res.success) return;
      isProtectionEnabled = false;
      resumeAt = res.resumeAt;
      updateProtectionUI();
    });
  } else {
    chrome.runtime.sendMessage({ action: 'toggle_protection', enabled: true }, () => {
      if (chrome.runtime.lastError) return;
      isProtectionEnabled = true;
      resumeAt = 0;
      updateProtectionUI();
    });
  }
});

// Hide an element (picker runs in the page; the popup closes so the page is usable)
const PICKER_ERRORS = {
  paused: 'Protection is paused', whitelisted: 'This site is whitelisted',
  'unsupported-page': 'Not available on this page', 'inject-failed': 'Could not start the picker', 'no-tab': 'No active tab'
};
pickerBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'start_picker', tabId: activeTabId }, (res) => {
    if (chrome.runtime.lastError || !res) return;
    if (res.stopped) { showStatus('Hide element is off'); return; }
    if (res.success) { window.close(); return; }
    setStatus('warn', PICKER_ERRORS[res.reason] || 'Could not start the picker');
  });
});

// ─── FINGERPRINT PROTECTION FOR THIS SITE (back side) ───
const FP_NOTES = {
  on:     'Noise on canvas & audio readouts',
  user:   'Your choice for this site',
  auto:   'Off: this site showed a bot check'
};
function renderFingerprint(fp) {
  if (!fp || !fpSwitch) return;
  fpRow.classList.toggle('off', !fp.on);
  fpOn = !!fp.on;
  updateIndicators();
  if (document.activeElement !== fpSwitch) fpSwitch.checked = !!fp.on;
  let note;
  if (!isProtectionEnabled) note = 'Protection is paused';
  else if (isWhitelisted) note = 'Site is whitelisted: everything is off';
  else if (!fp.on) note = FP_NOTES[fp.reason] || 'Off';
  else note = fp.reason === 'user' ? FP_NOTES.user : FP_NOTES.on;
  fpNote.textContent = note;
  fpSwitch.disabled = !currentDomain || !isProtectionEnabled || isWhitelisted;
}

if (fpSwitch) fpSwitch.addEventListener('change', () => {
  chrome.runtime.sendMessage({ action: 'set_fp_site', domain: currentDomain, enabled: fpSwitch.checked }, (res) => {
    if (chrome.runtime.lastError || !res || !res.success) { fpSwitch.checked = !fpSwitch.checked; return; }
    renderFingerprint(res.fp);
    fpHint.hidden = false;           // already-open pages keep what they loaded
    setTimeout(() => { fpHint.hidden = true; }, 6000);
  });
});

// ─── FILTER LISTS (back side) ───
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderLists(list) {
  listsBox.textContent = '';
  for (const r of list) {
    const row = el('div', 'list-row' + (r.enabled ? '' : ' off'));
    const name = el('div', 'list-name', r.short);
    name.appendChild(el('small', '', `${(r.count || 0).toLocaleString()} rules${r.locked ? ' · always on' : ''}`));
    name.title = r.label;
    const sw = el('input', 'sw');
    sw.type = 'checkbox';
    sw.checked = r.enabled;
    sw.disabled = !!r.locked;
    sw.addEventListener('change', () => {
      chrome.runtime.sendMessage({ action: 'set_ruleset', id: r.id, enabled: sw.checked }, (res) => {
        if (chrome.runtime.lastError || !res || !res.success) { sw.checked = !sw.checked; return; }
        renderLists(res.rulesets);
      });
    });
    row.append(name, sw);
    listsBox.appendChild(row);
  }
}

function loadLists() {
  chrome.runtime.sendMessage({ action: 'get_rulesets' }, (res) => {
    if (chrome.runtime.lastError || !res || !res.rulesets) return;
    renderLists(res.rulesets);
  });
}

// ─── ELEMENTS HIDDEN BY THE USER (back side) ───
function showReloadHint(needsReload) {
  rulesHint.hidden = !needsReload;
  rulesHint.textContent = needsReload ? 'Reload the page to see the element again.' : '';
}

function renderRules(rules) {
  rulesBox.textContent = '';
  rulesActions.hidden = rules.length === 0;
  if (rules.length === 0) {
    rulesBox.appendChild(el('div', 'tools-empty', 'Nothing hidden yet — use “Hide element” on the page.'));
    return;
  }
  for (const r of rules) {
    const row = el('div', 'rule-row');
    const label = r.host === currentDomain ? r.selector : `${r.host} · ${r.selector}`;
    const sel = el('span', 'rule-sel', label);
    sel.title = `${r.host}: ${r.selector}`;
    const x = el('button', 'rule-x', '✕');
    x.title = 'Show this element again';
    x.addEventListener('click', () => {
      chrome.runtime.sendMessage({ action: 'remove_user_rule', host: r.host, selector: r.selector, tabId: activeTabId }, (res) => {
        if (chrome.runtime.lastError || !res || !res.success) return;
        showReloadHint(res.needsReload);
        loadRules();
      });
    });
    row.append(sel, x);
    rulesBox.appendChild(row);
  }
}

function loadRules() {
  if (!currentDomain) { renderRules([]); return; }
  chrome.runtime.sendMessage({ action: 'get_user_rules', domain: currentDomain }, (res) => {
    if (chrome.runtime.lastError || !res || !res.rules) return;
    renderRules(res.rules);
  });
}

clearRulesBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'clear_user_rules', domain: currentDomain, tabId: activeTabId }, (res) => {
    if (chrome.runtime.lastError || !res || !res.success) return;
    showReloadHint(res.needsReload);
    loadRules();
  });
});

// Whitelist toggle
siteToggleBtn.addEventListener('click', () => {
  if (!currentDomain) return;
  const action = isWhitelisted ? 'unwhitelist_site' : 'whitelist_site';
  chrome.runtime.sendMessage({ action, domain: currentDomain }, () => {
    if (chrome.runtime.lastError) return;
    isWhitelisted = !isWhitelisted;
    updateWhitelistUI();
  });
});

// Flip to details
detailsBtn.addEventListener('click', () => {
  card.classList.add('flipped');
  loadStats(); // refresh category counts
  loadLists();
  loadRules();
});

// Flip back
flipBackBtn.addEventListener('click', () => {
  card.classList.remove('flipped');
});

// Reset stats
resetBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'reset_stats' }, () => {
    if (chrome.runtime.lastError) return;
    blockedDisplay.textContent = '0';
    sessionVal.textContent = '0';
    threatEmoji.textContent = '🟢';
    threatLabel.textContent = 'CLEAN';
    threatLabel.style.color = '#00ff88';
    Object.values(catEls).forEach(el => { el.textContent = '0'; });
    renderBars({});
  });
});

// ─── INIT ───
document.getElementById('pc-foot').textContent =
  `Parasite Cloud v${chrome.runtime.getManifest().version} · everything stays on this device`;
loadProtectionState();
chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
  const tab = tabs && tabs[0];
  if (tab && tab.id > 0 && /^https?:/i.test(tab.url || '')) await syncMatchedRules(tab.id);
  loadStats();
  loadSiteStatus();
});

// The panel stays open while the user switches tabs and pages: follow them right away
function refreshAll() {
  loadStats();
  loadSiteStatus();
  loadProtectionState();      // keeps the "back in N min" countdown fresh
}
chrome.tabs.onActivated.addListener(refreshAll);
chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.status === 'complete' || info.url) refreshAll(); });

// A click in the panel is a user gesture, so getMatchedRules() is exempt from Chrome's quota there:
// use it to catch up on what the current page has blocked (throttled)
let lastGestureSync = 0;
document.addEventListener('pointerdown', () => {
  if (activeTabId == null || Date.now() - lastGestureSync < 8000) return;
  lastGestureSync = Date.now();
  syncMatchedRules(activeTabId).then(refreshAll);
});

// No polling: the background tells an open panel when the counters or the protection state changed,
// so a panel that stays open all day does not keep the service worker awake.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && (msg.event === 'stats_changed' || msg.event === 'state_changed')) refreshAll();
});

// Only while a "pause for 1 h" is running: keep the "back in N min" countdown fresh
setInterval(() => { if (resumeAt) loadProtectionState(); }, 20000);

})();
