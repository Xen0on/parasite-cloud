/**
 * PARASITE CLOUD - COOKIE CONSENT INSIDE A CONSENT-PLATFORM FRAME
 *
 * Sourcepoint shows its message in a cross-origin iframe (cdn.privacy-mgmt.com, or a first-party alias such as
 * sourcepoint.example.com) at ".../index.html?hasCsp=true&message_id=...". The page around it cannot reach the
 * buttons, so consent.js could only hide such a banner. This script runs inside that frame and presses the
 * platform's own "reject all" button (choice type 13).
 *
 * Never pressed: "accept" (type 11), "options" (type 12), "reject and subscribe" (type 9, a paywall).
 * If the message has no plain reject button, nothing is clicked and consent.js hides the banner as before.
 */
(function () {
'use strict';
if (window.top === window) return;                                   // only ever inside a frame
if (!/[?&]message_id=\d/.test(location.search)) return;
if (window.__parasiteConsentFrameLoaded) return;
window.__parasiteConsentFrameLoaded = true;

const REJECT = 'button.sp_choice_type_13, .message-button.sp_choice_type_13';
const MAX_TRIES = 40;                                                // 40 x 250 ms = 10 s, same window as consent.js

// is protection active on the page this frame belongs to (not paused, not whitelisted)?
function whenActive(run) {
  try {
    chrome.runtime.sendMessage({ action: 'get_page_context', statusOnly: true }, (res) => {
      if (chrome.runtime.lastError || !res || res.active !== true) return;
      run();
    });
  } catch (e) { /* extension reloaded */ }
}

let tries = 0;
function look() {
  const btn = document.querySelector(REJECT);
  if (btn) { btn.click(); return; }
  if (++tries < MAX_TRIES) setTimeout(look, 250);
}

whenActive(look);
})();
