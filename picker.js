/**
 * PARASITE CLOUD - ELEMENT PICKER ("hide an element")
 * Injected on demand by the background (chrome.scripting.executeScript) when the user clicks
 * "Hide an element" in the popup. Runs in the isolated world of the top frame only.
 *
 *   hover   -> highlights the element under the cursor
 *   click   -> selects it (clicks never reach the page while the picker is on)
 *   ↑ / ↓   -> parent / back to the child you came from        S -> all similar elements
 *   Enter   -> hide it (and remember it for this site)     Esc / right-click / Cancel -> leave
 *
 * The overlay lives in a closed shadow root, so page CSS and page scripts cannot touch or detect it.
 */
(function () {
'use strict';
// Clicking "Hide element" a second time turns the picker off again
if (window.__pcPickerActive) { if (window.__pcPickerStop) window.__pcPickerStop(); return 'stopped'; }
window.__pcPickerActive = true;

// ───────────────────────── selector generation ─────────────────────────
const unstableClass = (c) =>
  c.length > 40 || /\d{3,}/.test(c) || /__[A-Za-z0-9_-]{4,}$/.test(c) ||        // CSS-modules hashes: Foo_bar__x1Yz2
  /^(css|sc|jsx|styled|emotion|chakra|MuiBox)-/.test(c) || /^(js|is|has|active|open|show|hover|focus)[-_]/i.test(c);
const unstableId = (id) => id.length > 40 || /\d{4,}/.test(id) || /^(css|sc|jsx|:r)/.test(id) || /[:\s]/.test(id);

const esc = (s) => CSS.escape(s);
function count(sel) { try { return document.querySelectorAll(sel).length; } catch (e) { return -1; } }

function classPart(el) {
  return [...el.classList].filter(c => !unstableClass(c)).slice(0, 3).map(c => '.' + esc(c)).join('');
}

function segment(el) {
  if (el.id && !unstableId(el.id)) return '#' + esc(el.id);
  const tag = el.tagName.toLowerCase();
  let seg = tag + classPart(el);
  const parent = el.parentElement;
  if (parent) {
    const siblings = [...parent.children];
    if (siblings.filter(s => s.matches(seg)).length > 1) seg += ':nth-child(' + (siblings.indexOf(el) + 1) + ')';
  }
  return seg;
}

// Shortest selector that matches exactly this element (walks up until it is unique)
function uniqueSelector(el) {
  const parts = [];
  for (let cur = el, depth = 0; cur && cur.nodeType === 1 && cur !== document.documentElement && depth < 7; cur = cur.parentElement, depth++) {
    parts.unshift(segment(cur));
    const sel = parts.join(' > ');
    if (count(sel) === 1) return sel;
  }
  return parts.join(' > ');
}

// "all similar": tag + stable classes only (no position), if the element has stable classes
function similarSelector(el) {
  const classes = classPart(el);
  if (!classes) return null;
  const sel = el.tagName.toLowerCase() + classes;
  return count(sel) > 0 ? sel : null;
}

// ───────────────────────── overlay UI ─────────────────────────
const host = document.createElement('div');
host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
const ui = host.attachShadow({ mode: 'closed' });
ui.innerHTML = `
<style>
  /* Same metal and glass as the orb. System fonts only: loading the orb's fonts into a page would cost
     a download and let the site see the extension. No animations, no blur. */
  .box { position: fixed; border: 2px solid #2fa84a; background: rgba(64,200,90,.18); box-sizing: border-box;
         pointer-events: none; display: none; border-radius: 3px; box-shadow: 0 0 0 1px rgba(255,255,255,.85); }
  .box.sel { border-color: #cf2f25; background: rgba(207,47,37,.16); }
  .tag { position: fixed; font: 11px/1.3 Consolas, 'Courier New', monospace; color: #0e2417;
         background: linear-gradient(#ffffff, #d5dbde); padding: 3px 8px; border: 1px solid #4f585d; border-radius: 9px;
         pointer-events: none; display: none; max-width: 70vw; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
         box-shadow: 0 1px 3px rgba(0,0,0,.35); }
  .bar { position: fixed; left: 0; right: 0; bottom: 22px; margin: 0 auto; width: fit-content; display: flex; gap: 9px; align-items: center;
         flex-wrap: wrap; justify-content: center; max-width: 92vw; box-sizing: border-box; pointer-events: auto;
         padding: 8px 10px 8px 18px; border-radius: 24px; border: 1px solid #4f585d;
         background: linear-gradient(#f6f8f9 0%, #dde2e5 38%, #b9c1c6 62%, #cfd5d9 100%);
         box-shadow: inset 0 0 0 1px rgba(255,255,255,.7), 0 4px 14px rgba(0,0,0,.4);
         font: 13px 'Varela Round', 'Segoe UI', system-ui, sans-serif; color: #0e2417; text-shadow: 0 1px 0 rgba(255,255,255,.6); }
  .bar b { color: #17783a; font-weight: 600; }
  .name { font-weight: 600; letter-spacing: .09em; text-transform: uppercase; font-size: 11px; color: #17783a; }
  .sel-text { font: 11px Consolas, 'Courier New', monospace; color: #23402c; max-width: 46vw; overflow: hidden; text-overflow: ellipsis;
              white-space: nowrap; padding: 6px 11px; border-radius: 13px; text-shadow: none;
              background: rgba(255,255,255,.6); border: 1px solid rgba(255,255,255,.9); box-shadow: inset 0 1px 3px rgba(0,0,0,.28); }
  button { font: 13px 'Varela Round', 'Segoe UI', system-ui, sans-serif; height: 30px; padding: 0 13px; border-radius: 15px; cursor: pointer;
           white-space: nowrap; color: #0e2417; text-shadow: 0 1px 0 rgba(255,255,255,.55); border: 1px solid #4f585d;
           background: linear-gradient(#ffffff 0%, #d9dfe2 20%, #b3bcc1 48%, #98a2a7 50%, #bcc5c9 72%, #f3f6f7 100%);
           box-shadow: inset 0 0 0 1px rgba(255,255,255,.65), 0 2px 3px rgba(0,0,0,.45); }
  button:hover { border-color: #2c6b14; background: linear-gradient(#ffffff 0%, #e2f3d8 20%, #bfdcae 48%, #a5cb90 50%, #c9e6b8 72%, #f7fff2 100%); }
  button:active { box-shadow: inset 0 2px 4px rgba(0,0,0,.3); }
  button:focus-visible { outline: 2px solid #0b6b2a; outline-offset: 2px; }
  button.primary { color: #0d3d08; border-color: #3f9a1c; background: linear-gradient(#e6ffc6, #a4ee62 50%, #7fdc3c 52%, #b9f783); }
  button.primary:hover { background: linear-gradient(#f1ffdc, #b7f67c 50%, #92e653 52%, #c9fb9c); }
  button.danger:hover { border-color: #9c1313; background: linear-gradient(#ffffff 0%, #f6dcd9 20%, #e2b4ae 48%, #d39b94 50%, #e6bdb7 72%, #fff5f3 100%); }
  label { display: flex; gap: 5px; align-items: center; cursor: pointer; }
  input { accent-color: #2fa84a; margin: 0; }
  [hidden] { display: none !important; }
</style>
<div class="box" id="box"></div>
<div class="tag" id="tag"></div>
<div class="bar" id="bar">
  <span id="hint"><span class="name">Hide element</span> &nbsp;Click what you want to remove. <b>Esc</b> or <b>right-click</b> to leave.</span>
  <span id="sel" class="sel-text" hidden></span>
  <button id="up" hidden title="Select the parent element (↑)">↑ Parent</button>
  <button id="down" hidden title="Back to the child (↓)">↓ Child</button>
  <label id="simWrap" hidden><input type="checkbox" id="sim"> all similar</label>
  <button id="ok" class="primary" hidden>Hide (Enter)</button>
  <button id="cancel" class="danger">✕ Cancel</button>
</div>`;
const $ = (id) => ui.getElementById(id);
const box = $('box'), tag = $('tag'), hint = $('hint'), selText = $('sel');
const btn = { up: $('up'), down: $('down'), ok: $('ok'), cancel: $('cancel') };
const sim = $('sim'), simWrap = $('simWrap');
document.documentElement.appendChild(host);

// ───────────────────────── state ─────────────────────────
let hovered = null;
let chosen = null;
const childStack = [];       // elements we climbed down from (for ⬇)
let raf = 0;

const isPage = (el) => el && el.nodeType === 1 && el !== host && el !== document.documentElement && el !== document.body;

function place(el, selected) {
  if (!el) { box.style.display = 'none'; tag.style.display = 'none'; return; }
  const r = el.getBoundingClientRect();
  box.className = 'box' + (selected ? ' sel' : '');
  Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  const name = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + classPart(el);
  tag.textContent = name + '  ' + Math.round(r.width) + '×' + Math.round(r.height);
  tag.style.display = 'block';
  tag.style.left = Math.max(4, Math.min(r.left, innerWidth - 240)) + 'px';
  tag.style.top = (r.top > 26 ? r.top - 24 : r.bottom + 4) + 'px';
}

function currentSelector() {
  if (!chosen) return '';
  return (sim.checked && similarSelector(chosen)) || uniqueSelector(chosen);
}

function refreshBar() {
  const selected = !!chosen;
  hint.hidden = selected;
  selText.hidden = !selected;
  btn.up.hidden = btn.ok.hidden = !selected;
  btn.down.hidden = !selected || childStack.length === 0;
  simWrap.hidden = !selected || !similarSelector(chosen);
  if (selected) {
    const sel = currentSelector();
    selText.textContent = sel;
    selText.title = sel;
    const n = count(sel);
    btn.ok.textContent = 'Hide ' + (n > 1 ? n + ' elements' : 'it') + ' (Enter)';
  }
  place(chosen || hovered, !!chosen);
}

function choose(el) {
  if (!isPage(el)) return;
  chosen = el;
  refreshBar();
}

// ───────────────────────── actions ─────────────────────────
function stop() {
  cancelAnimationFrame(raf);
  for (const [type, fn] of listeners) window.removeEventListener(type, fn, true);
  host.remove();
  window.__pcPickerActive = false;
  window.__pcPickerStop = null;
}
window.__pcPickerStop = stop;

function toast(text) {
  const t = document.createElement('div');
  t.textContent = text;
  t.style.cssText = 'all:initial;position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:2147483647;' +
    'font:13px "Varela Round","Segoe UI",system-ui,sans-serif;color:#0e2417;border:1px solid #4f585d;border-radius:20px;padding:9px 18px;' +
    'background:linear-gradient(#f6f8f9,#dde2e5 38%,#b9c1c6 62%,#cfd5d9);box-shadow:inset 0 0 0 1px rgba(255,255,255,.7),0 4px 14px rgba(0,0,0,.4);';
  document.documentElement.appendChild(t);
  setTimeout(() => t.remove(), 1800);
}

function confirmHide() {
  const selector = currentSelector();
  if (!selector) return;
  try {
    chrome.runtime.sendMessage({ action: 'add_user_rule', selector }, (res) => {
      if (chrome.runtime.lastError || !res || !res.success) {
        toast('Could not save the rule' + (res && res.reason ? ' (' + res.reason + ')' : ''));
      } else {
        toast('Hidden and remembered for this site. You can undo it in the extension popup.');
      }
    });
  } catch (e) { toast('Could not save the rule'); }
  stop();
}

function goUp() {
  if (!chosen) return;
  const p = chosen.parentElement;
  if (!isPage(p)) return;
  childStack.push(chosen);
  chosen = p;
  refreshBar();
}
function goDown() {
  if (!childStack.length) return;
  chosen = childStack.pop();
  refreshBar();
}

btn.ok.addEventListener('click', confirmHide);
btn.cancel.addEventListener('click', stop);
btn.up.addEventListener('click', goUp);
btn.down.addEventListener('click', goDown);
sim.addEventListener('change', refreshBar);

// ───────────────────────── page events (capture: the page must not react) ─────────────────────────
const fromOurUi = (e) => e.target === host;
const BLOCKED = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'dblclick', 'touchstart', 'touchend', 'submit'];

const listeners = [
  ['mousemove', (e) => {
    if (!host.isConnected) document.documentElement.appendChild(host);   // the page threw our bar away: put it back
    if (chosen || fromOurUi(e)) return;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (chosen) return;   // clicked in the same frame: keep the red "selected" frame
      const el = document.elementFromPoint(e.clientX, e.clientY);
      hovered = isPage(el) ? el : null;
      place(hovered, false);
    });
  }],
  ['click', (e) => {
    if (fromOurUi(e)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    childStack.length = 0;
    choose(document.elementFromPoint(e.clientX, e.clientY));
  }],
  ['contextmenu', (e) => { e.preventDefault(); e.stopImmediatePropagation(); stop(); }],   // right-click = leave
  ['keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); stop(); }
    else if (e.key === 'Enter' && chosen) { e.preventDefault(); e.stopImmediatePropagation(); confirmHide(); }
    else if (e.key === 'ArrowUp' && chosen) { e.preventDefault(); e.stopImmediatePropagation(); goUp(); }
    else if (e.key === 'ArrowDown' && chosen) { e.preventDefault(); e.stopImmediatePropagation(); goDown(); }
    else if ((e.key === 's' || e.key === 'S') && chosen && !simWrap.hidden && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault(); e.stopImmediatePropagation(); sim.checked = !sim.checked; refreshBar();   // "all similar"
    }
  }],
  ['scroll', () => { place(chosen || hovered, !!chosen); }],
  ['resize', () => { place(chosen || hovered, !!chosen); }]
];
for (const type of BLOCKED) {
  listeners.push([type, (e) => { if (!fromOurUi(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }]);
}
for (const [type, fn] of listeners) window.addEventListener(type, fn, { capture: true, passive: false });

refreshBar();
try { window.focus(); } catch (e) {}   // so Esc works straight away, without clicking the page first
return 'started';
})();
