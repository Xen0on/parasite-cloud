/**
 * PARASITE CLOUD - COOKIE CONSENT AUTO-REJECT
 *
 * Strategy (in this order):
 *   1. Known consent platforms (OneTrust, Cookiebot, Didomi, Usercentrics, ...): click their own
 *      "reject" control, including two-step flows ("settings" -> "refuse all") and shadow DOM.
 *   2. Any banner-like container (class/id mentions cookie / consent / gdpr): click a button whose
 *      text says reject / only necessary / continue without accepting (EN DE FR ES IT NL PL PT CS).
 *   3. Banners with meaningless names: recognised by what they say. A dialog that talks about cookies and has an
 *      "accept all" button is searched for a reject button; without one it is hidden after a few seconds.
 *   4. If nothing could be rejected within the window: hide the banner and unlock page scrolling.
 *
 * While we work, known banners are made invisible (opacity 0) instead of display:none — hidden
 * elements cannot be clicked reliably, invisible ones can. Once the CMP closes itself we remove
 * our style again, so the user can still open the cookie settings later.
 *
 * Only "reject / necessary only" is ever clicked. "Accept" and ambiguous "save settings" never.
 */
(function () {
'use strict';
if (window.__parasiteConsentLoaded) return;
window.__parasiteConsentLoaded = true;

const WINDOW_MS = 10000;      // keep looking for a banner this long
const SEQ_WAIT_MS = 2500;     // max wait for the next control of a two-step flow

// ─── known consent platforms ───
// box: container selector; attempts: alternative click sequences (first one whose first control exists wins)
const CMPS = [
  { name: 'onetrust',  box: '#onetrust-consent-sdk',
    attempts: [['#onetrust-reject-all-handler'], ['#onetrust-pc-btn-handler', '.ot-pc-refuse-all-handler']] },
  { name: 'cookiebot', box: '#CybotCookiebotDialog',
    attempts: [['#CybotCookiebotDialogBodyButtonDecline']] },
  { name: 'didomi',    box: '#didomi-host',
    attempts: [['#didomi-notice-disagree-button'], ['.didomi-continue-without-agreeing']] },
  { name: 'usercentrics', box: '#usercentrics-root', shadow: '#usercentrics-root',
    attempts: [['button[data-testid="uc-deny-all-button"]']] },
  { name: 'eccm', box: '#eccm-shadow-host', shadow: '#eccm-shadow-host',          // Alior Bank
    attempts: [['.eccmm-dialog [class*="eccmm-deny-all-btn"]']] },
  { name: 'cookieyes', box: '.cky-consent-container',
    attempts: [['.cky-btn-reject']] },
  { name: 'complianz', box: '#cmplz-cookiebanner-container, .cmplz-cookiebanner',
    attempts: [['.cmplz-deny']] },
  { name: 'cookienotice', box: '#cookie-notice',
    attempts: [['#cn-refuse-cookie']] },
  { name: 'cookielawinfo', box: '#cookie-law-info-bar',
    attempts: [['#wt-cli-reject-btn', '#cookie_action_close_header_reject']] },
  { name: 'iubenda',   box: '#iubenda-cs-banner',
    attempts: [['.iubenda-cs-reject-btn']] },
  { name: 'osano',     box: '.osano-cm-window',
    attempts: [['.osano-cm-denyAll']] },
  { name: 'termly',    box: '#termly-code-snippet-support',
    attempts: [['[data-tid="banner-decline"]']] },
  { name: 'trustarc',  box: '#truste-consent-track',
    attempts: [['#truste-consent-required']] },
  { name: 'klaro',     box: '.klaro',
    attempts: [['.klaro .cn-decline']] },
  { name: 'fundingchoices', box: '.fc-consent-root',
    attempts: [['.fc-cta-do-not-consent']] },
  // Cross-origin iframe: consent-frame.js presses "reject all" inside it; here we only keep the box out of sight.
  // Some sites disguise the container (random id, patched querySelector), so it is also recognised by what
  // they cannot rename: the dialog's label and the message iframe itself.
  { name: 'sourcepoint',
    box: "[id^='sp_message_container_'], div[aria-labelledby^='sp_message_iframe_'], div:has(> iframe[title='SP Consent Message'])",
    attempts: [] }
];

// ─── generic fallback ───
const GENERIC_BOX = "[class*='cookie' i],[class*='consent' i],[class*='gdpr' i]," +
  "[id*='cookie' i],[id*='consent' i],[id*='gdpr' i],[class*='rodo' i],[id*='rodo' i]," +
  "[role='dialog'][aria-label*='cookie' i],[role='dialog'][aria-label*='consent' i]";
const BUTTONS = "button, a, [role='button'], input[type='button'], input[type='submit']";

const REJECT_TEXT = new RegExp('^(?:' + [
  // English
  '(?:reject|decline|deny|refuse|disagree|disallow)(?: all)?(?: (?:optional|non-essential|non essential|additional|marketing))?(?: cookies)?',
  '(?:(?:accept|allow|use|continue with)(?: only)? )?(?:strictly |only )?(?:necessary|essential|required)(?: cookies)?(?: only)?',
  'continue without (?:accepting|agreeing|consent)',
  'no,? thanks?',
  'i do not (?:accept|agree|consent)',
  'do not (?:accept|agree|consent|sell)(?: my (?:data|information))?',
  // German
  '(?:alle |optionale |nicht (?:erforderliche|notwendige|essenzielle) )?(?:cookies )?ablehnen',
  'nur (?:notwendige|erforderliche|essenzielle|essentielle)(?: cookies)?',
  'ohne zustimmung fortfahren',
  // French
  '(?:tout )?refuser(?: (?:tous )?les cookies(?: facultatifs| optionnels| non essentiels)?)?',
  'continuer sans accepter',
  'uniquement (?:les cookies )?(?:nécessaires|essentiels)',
  // Spanish / Portuguese / Italian / Dutch / Czech
  'rechazar(?: todo| todas)?(?: las)?(?: cookies)?(?: opcionales| no esenciales)?',
  'solo (?:las )?(?:necesarias|esenciales)',
  'rejeitar(?: tudo| todos)?(?: os)?(?: cookies)?(?: opcionais| não essenciais)?',
  'recusar',
  'rifiuta(?: tutto| tutti)?(?: i)?(?: cookie)?(?: opzionali| facoltativi| non essenziali)?',
  'solo (?:i )?necessari',
  '(?:alles |alle |optionele )?(?:cookies )?weigeren',
  'alleen (?:noodzakelijke|essentiële)',
  'odmítnout(?: vše)?',
  // Polish
  '(?:odrzuć|odrzucam)(?: wszystkie| wszystko)?(?: opcjonalne| dodatkowe| nieobowiązkowe| zbędne)?(?: pliki cookie| cookies| ciasteczka)?',
  'nie zgadzam się',
  'nie wyrażam zgody',
  'nie akceptuję',
  'odmawiam',
  '(?:(?:akceptuj|akceptuję|zaakceptuj|zezwól|zezwalaj)(?: na)? )?tylko (?:na )?(?:niezbędne|wymagane|konieczne)(?: pliki cookie| cookies| ciasteczka)?',
  'kontynuuj bez (?:zgody|akceptacji)'
].join('|') + ')$', 'i');

// Loose keyword check used before anything that needs a layout (visibility, innerText). It only decides
// whether a button is worth a closer look; REJECT_TEXT above makes the real decision.
const REJECT_HINT = new RegExp([
  'reject', 'declin', 'deny', 'refus', 'disagree', 'disallow', 'necessary', 'essential', 'required', 'without', 'no,? thank', 'do not',
  'ablehnen', 'notwendige', 'erforderliche', 'essen[zt]ielle', 'ohne zustimmung',
  'sans accepter', 'nécessaires', 'essentiels',
  'rechazar', 'necesarias', 'esenciales', 'rejeitar', 'recusar', 'rifiuta', 'necessari', 'weigeren', 'noodzakelijke', 'essentiële', 'odmítnout',
  'odrzu', 'nie zgadzam', 'nie wyrażam', 'nie akceptuj', 'odmawiam', 'niezbędne', 'wymagane', 'konieczne', 'bez zgody', 'bez akceptacji'
].join('|'), 'i');
const MAX_GENERIC_BOXES = 300;     // candidate containers looked at per scan
const SCAN_MAX_DELAY_MS = 1000;

// a button that says "accept / agree" in any of its texts is never pressed, whatever else it says
// (except the "accept only necessary" wording, which REJECT_TEXT covers and this pattern does not)
const ACCEPT_TEXT = /^(?:accept|agree|allow|i accept|i agree|ok|got it|akceptuj|akceptuję|zgadzam się|zgoda|zezwól|akzeptieren|alle akzeptieren|zustimmen|accepter|tout accepter|aceptar|aceptar todo|accetta|accetta tutto|accepteren|aceitar)(?: all| wszystkie| wszystko| alle| tout| todo| tutto)?(?: cookies)?$/i;

// ─── banners recognised by what they say ───
// "accept everything" wording: only used to FIND a consent dialog, such a button is never pressed
const ACCEPT_ALL_TEXT = new RegExp('^(?:' + [
  '(?:accept|allow|agree to) (?:all|all cookies|cookies)(?: (?:and|&) (?:continue|close))?', 'accept (?:and|&) (?:continue|close)',
  '(?:akceptuj|akceptuję|zaakceptuj|zezwól na|zezwalaj na|zgadzam się na|zgoda na) (?:wszystkie|wszystko|zgody|pliki cookie|cookies)(?: pliki cookie| cookies| zgody)?',
  '(?:akceptuję|zgadzam się|akceptuj) i (?:przechodzę|przejdź)(?: dalej)?(?: do serwisu)?', 'przejdź do serwisu',
  '(?:alle|allen) (?:cookies )?(?:akzeptieren|zulassen|zustimmen)', 'tout accepter', 'accepter (?:tout|tous les cookies)',
  'aceptar (?:todo|todas|todas las cookies)', 'accetta (?:tutto|tutti|tutti i cookie)', 'alles accepteren', 'aceitar (?:tudo|todos)'
].join('|') + ')$', 'i');
const CONSENT_TOPIC = /cookie|ciasteczk|rodo|gdpr|dsgvo|\biab\b|partner/i;
const NO_REJECT_GRACE_MS = 3000;   // a recognised dialog gets this long to offer a reject button before it is hidden

const state = {
  spoken: new Map(),          // dialogs recognised by their text -> time first seen
  done: new Set(),            // CMP names already handled
  busy: new Set(),            // CMP names currently running a sequence
  clicked: new WeakSet(),     // buttons we already clicked
  hardHidden: new Set(),      // CMP names permanently hidden (fallback)
  softBoxes: new Set(),       // CMP names currently soft-hidden
  genericHandled: false,
  finished: false,
  unlock: false,              // we force-hid a banner -> the page's scroll lock has to go too
  observer: null,
  timer: null,
  delay: 150,                 // wait before the next scan, grows up to SCAN_MAX_DELAY_MS
  deadline: 0,
  styleEl: null
};

// ─── helpers ───
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function isVisible(el) {
  if (!el || !el.isConnected) return false;
  if (!el.getClientRects().length) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none';
}

function queryIn(cmp, selector) {
  const root = cmp.shadow ? (document.querySelector(cmp.shadow) || {}).shadowRoot : document;
  return root ? root.querySelector(selector) : null;
}

function norm(text) {
  return (text || '').replace(/\s+/g, ' ').replace(/[›»→>.!]+$/g, '').trim().toLowerCase();
}

// every text a button offers: what is written on it, its value, its accessibility label
// (YouTube writes "Reject all" on the button and a whole sentence in aria-label)
function buttonTexts(el) {
  const out = [];
  for (const raw of [el.innerText || el.textContent, el.value, el.getAttribute('aria-label')]) {
    const t = norm(typeof raw === 'string' ? raw : '');
    if (t && t.length <= 45 && !out.includes(t)) out.push(t);
  }
  return out;
}

// ─── hide style (soft = invisible but clickable, none = gone) ───
function renderStyle() {
  if (!state.styleEl) {
    state.styleEl = document.createElement('style');
    state.styleEl.id = 'parasite-consent-style';
  }
  const rules = [];
  for (const cmp of CMPS) {
    if (state.hardHidden.has(cmp.name)) rules.push(`${cmp.box}{display:none!important}`);
    else if (state.softBoxes.has(cmp.name)) rules.push(`${cmp.box}{opacity:0!important;pointer-events:none!important;transition:none!important}`);
  }
  // Only when WE removed a banner the site still thinks is open: its scroll lock would stay forever.
  // After a successful reject the site unlocks scrolling itself, and pages that keep the body
  // unscrollable on purpose (web apps, their own dialogs) must not be touched.
  if (state.unlock) rules.push('html,body{overflow:auto!important}');
  // Sourcepoint also pins the whole page (body: position fixed) for as long as its message is "open", which would
  // freeze the page behind a message nobody can see. The class is doubled to outweigh the platform's own rule.
  if (state.softBoxes.has('sourcepoint') || state.hardHidden.has('sourcepoint')) {
    rules.push('html.sp-message-open.sp-message-open,html.sp-message-open.sp-message-open body{overflow:visible!important;position:static!important;height:auto!important}');
  }
  state.styleEl.textContent = rules.join('\n');
  if (rules.length && !state.styleEl.isConnected) (document.head || document.documentElement).appendChild(state.styleEl);
  if (!rules.length && state.styleEl.isConnected) state.styleEl.remove();
}

// ─── known CMPs ───
async function runSequence(cmp, seq) {
  for (const sel of seq) {
    const t0 = Date.now();
    let el = null;
    while (Date.now() - t0 < SEQ_WAIT_MS) {
      el = queryIn(cmp, sel);
      if (el && !state.clicked.has(el)) break;
      el = null;
      await sleep(100);
    }
    if (!el) return null;
    state.clicked.add(el);
    el.click();
    await sleep(250);
    if (seq[seq.length - 1] === sel) return el;
  }
  return null;
}

async function handleKnown(cmp) {
  if (state.done.has(cmp.name) || state.busy.has(cmp.name) || state.hardHidden.has(cmp.name)) return;
  state.busy.add(cmp.name);
  try {
    for (const seq of cmp.attempts) {
      if (!queryIn(cmp, seq[0])) continue;
      const lastBtn = await runSequence(cmp, seq);
      if (lastBtn) { rejected(cmp, lastBtn); return; }
    }
  } finally {
    state.busy.delete(cmp.name);
  }
}

function rejected(cmp, btn) {
  state.done.add(cmp.name);
  // let the CMP close itself; if the same button is still on screen afterwards, hide the banner
  setTimeout(() => {
    state.softBoxes.delete(cmp.name);
    renderStyle();
    setTimeout(() => {
      if (btn.isConnected && isVisible(btn)) { state.hardHidden.add(cmp.name); state.unlock = true; renderStyle(); }
    }, 400);
  }, 1200);
}

// ─── generic fallback ───
function handleGeneric() {
  if (state.genericHandled) return;
  const boxes = document.querySelectorAll(GENERIC_BOX);
  for (let i = 0; i < boxes.length && i < MAX_GENERIC_BOXES; i++) {
    const box = boxes[i];
    if (box.matches('body, html, main, article, form')) continue;
    let boxVisible = null;                 // asking forces a layout: only done once a candidate button exists
    for (const btn of box.querySelectorAll(BUTTONS)) {
      if (state.clicked.has(btn)) continue;
      // cheap first look, no layout: does any of the button's texts even hint at "reject"?
      const rough = `${btn.textContent || ''} ${btn.value || ''} ${btn.getAttribute('aria-label') || ''}`;
      if (rough.length > 400 || !REJECT_HINT.test(rough)) continue;
      // a "display: contents" wrapper (Reddit) has no box of its own; the button's own check below decides then
      if (boxVisible === null) boxVisible = isVisible(box) || getComputedStyle(box).display === 'contents';
      if (!boxVisible) break;
      if (!isVisible(btn)) continue;
      const texts = buttonTexts(btn);
      if (!texts.some(t => REJECT_TEXT.test(t))) continue;
      if (texts.some(t => ACCEPT_TEXT.test(t))) continue;          // mixed signals: leave it alone
      state.clicked.add(btn);
      btn.click();
      state.genericHandled = true;
      setTimeout(renderStyle, 800);
      return;
    }
  }
}

// ─── dialogs recognised by their text ───
// from an "accept all" button up to the outermost dialog / fixed box around it that talks about cookies
function dialogAround(btn) {
  let found = null;
  for (let el = btn.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    const pos = getComputedStyle(el).position;
    if (pos === 'fixed' || pos === 'sticky' || el.matches('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) found = el;
  }
  return found && !found.matches('main, article') && CONSENT_TOPIC.test(found.textContent || '') ? found : null;
}

function handleSpoken() {
  if (state.genericHandled) return;
  for (const btn of document.querySelectorAll("button, [role='button'], a[href='#'], input[type='button'], input[type='submit']")) {
    const rough = btn.textContent || btn.value || '';
    if (rough.length > 80 || !ACCEPT_ALL_TEXT.test(norm(rough)) || !isVisible(btn)) continue;
    const box = dialogAround(btn);
    if (!box) continue;
    for (const b of box.querySelectorAll(BUTTONS)) {
      if (state.clicked.has(b) || !isVisible(b)) continue;
      const texts = buttonTexts(b);
      if (!texts.some(t => REJECT_TEXT.test(t)) || texts.some(t => ACCEPT_TEXT.test(t) || ACCEPT_ALL_TEXT.test(t))) continue;
      state.clicked.add(b);
      b.click();
      state.genericHandled = true;
      return;
    }
    if (!state.spoken.has(box)) { state.spoken.set(box, Date.now()); setTimeout(schedule, NO_REJECT_GRACE_MS + 100); }
    else if (Date.now() - state.spoken.get(box) > NO_REJECT_GRACE_MS) { removeDialog(box); state.genericHandled = true; }
    return;
  }
}

function removeDialog(box) {
  // a modal <dialog> keeps the page behind it inert even when it is not displayed
  const modal = box.matches('dialog') ? box : box.querySelector('dialog[open]');
  if (modal) { try { modal.close(); } catch (e) { /* not open */ } }
  box.style.setProperty('display', 'none', 'important');
  state.unlock = true;
  renderStyle();
  forceUnlock();
  setTimeout(forceUnlock, 1500);          // some pages set their lock again when the dialog changes
}

// Locks a style sheet cannot undo: inline "overflow: hidden !important" (Empik) and a blurred page (WP)
function forceUnlock() {
  for (const el of [document.documentElement, document.body]) {
    if (el && el.style.getPropertyPriority('overflow') === 'important' && /hidden|clip/.test(el.style.getPropertyValue('overflow'))) el.style.setProperty('overflow', 'auto', 'important');
  }
  if (!document.body) return;
  for (const el of document.querySelectorAll('body, body > *, body > * > *, body > * > * > *')) {
    if (el.clientWidth > innerWidth * 0.6 && /blur\(/.test(getComputedStyle(el).filter)) el.style.setProperty('filter', 'none', 'important');
  }
}

// Last resort: banner could not be rejected -> hide fixed/sticky consent boxes
function hideStubbornBanners() {
  for (const cmp of CMPS) {
    if (state.done.has(cmp.name)) continue;
    // only a banner that is still on screen: one the platform closed itself (for example after consent-frame.js
    // pressed "reject" inside its iframe) stays untouched, so the site's "cookie settings" link keeps working
    let onScreen = false;
    try { onScreen = [...document.querySelectorAll(cmp.box)].some(isVisible); } catch (e) { /* selector not supported */ }
    if (onScreen) { state.hardHidden.add(cmp.name); state.unlock = true; }
    state.softBoxes.delete(cmp.name);
  }
  if (!state.genericHandled) {
    for (const box of document.querySelectorAll(GENERIC_BOX)) {
      if (!isVisible(box) || box.matches('body, html, main, article, form')) continue;
      const pos = getComputedStyle(box).position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      box.style.setProperty('display', 'none', 'important');
      state.unlock = true;
    }
  }
  renderStyle();
  if (state.unlock) { forceUnlock(); setTimeout(forceUnlock, 1500); }
}

// ─── driver ───
function scan() {
  state.timer = null;
  for (const cmp of CMPS) {
    if (cmp.attempts.length && document.querySelector(cmp.box)) handleKnown(cmp);
  }
  handleGeneric();
  handleSpoken();
  if (Date.now() > state.deadline) finish();
}

// Banners show up early: look often at first, then less and less (150 ms ... 1 s), so a page that keeps
// changing for the whole window is scanned about a dozen times instead of sixty.
function schedule() {
  if (state.timer) return;
  state.timer = setTimeout(scan, state.delay);
  state.delay = Math.min(Math.round(state.delay * 1.5), SCAN_MAX_DELAY_MS);
}

function finish() {
  if (state.finished) return;
  state.finished = true;
  if (state.observer) { state.observer.disconnect(); state.observer = null; }
  clearTimeout(state.timer);
  setTimeout(hideStubbornBanners, 800);   // give running sequences time to finish first
}

function start() {
  state.deadline = Date.now() + WINDOW_MS;
  // known boxes are invisible from the first paint until we handled them
  for (const cmp of CMPS) state.softBoxes.add(cmp.name);
  renderStyle();

  state.observer = new MutationObserver(schedule);
  state.observer.observe(document.documentElement, { childList: true, subtree: true });
  schedule();
  setTimeout(() => { scan(); }, WINDOW_MS + 200);   // makes sure finish() runs even on a quiet page
}

window.__pcContext.then((ctx) => { if (ctx && ctx.active) start(); });

})();
