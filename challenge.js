/**
 * PARASITE CLOUD - BOT-CHECK DETECTOR
 * ISOLATED world, top frame only.
 *
 * If the page we are looking at IS a bot-protection challenge (DataDome slider, PerimeterX "press & hold",
 * Cloudflare "Just a moment...", Imperva), tell the background once. It then switches the fingerprint guard
 * off for that site (30 days) and reloads the tab, because any tampering with browser APIs can be what
 * triggered the challenge. We only react to full-page challenges (almost no text), never to a captcha
 * that is merely embedded in a normal page such as a login form.
 */
(function () {
'use strict';
if (window.__parasiteChallengeLoaded || window.top !== window) return;
window.__parasiteChallengeLoaded = true;

function detect() {
  const text = ((document.body && document.body.innerText) || '').trim();
  const short = text.length < 700;
  const title = document.title || '';

  // DataDome (Allegro, Vinted, Leboncoin ...): challenge lives in an iframe from captcha-delivery.com
  if (short && document.querySelector('iframe[src*="captcha-delivery.com"], script[src*="captcha-delivery.com"]')) return 'datadome';
  // PerimeterX / HUMAN "press & hold"
  if (short && document.querySelector('#px-captcha, .px-captcha-container')) return 'perimeterx';
  // Cloudflare interstitial
  if (/^(just a moment|attention required|one more step)/i.test(title) &&
      document.querySelector('#challenge-form, #challenge-running, #cf-challenge-running, .cf-browser-verification, script[src*="challenge-platform"]')) return 'cloudflare';
  // Imperva / Incapsula block page
  if (short && /incapsula incident id|_incapsula_resource/i.test(text + ' ' + (document.documentElement.innerHTML || '').slice(0, 3000))) return 'imperva';
  return null;
}

let sent = false;
function check() {
  if (sent) return true;
  let kind = null;
  try { kind = detect(); } catch (e) { return false; }
  if (!kind) return false;
  sent = true;
  try { chrome.runtime.sendMessage({ action: 'challenge_detected', kind }, () => void chrome.runtime.lastError); } catch (e) {}
  return true;
}

// Challenge pages build themselves a moment after load: look a few times, then stop (no permanent observer)
let tries = 0;
function poll() {
  if (check() || ++tries > 16) return;
  setTimeout(poll, 700);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(poll, 400), { once: true });
else setTimeout(poll, 400);
})();
