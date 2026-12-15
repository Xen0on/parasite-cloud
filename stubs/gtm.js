// Parasite Cloud - neutered Google Tag Manager / gtag. Loads nothing, but fires
// eventCallback handlers so pages that wait for GTM never hang.
(function () {
  'use strict';
  var w = window;
  var dl = w.dataLayer = w.dataLayer || [];
  function fire(item) {
    if (item && typeof item === 'object' && typeof item.eventCallback === 'function') {
      try { item.eventCallback(); } catch (e) {}
    }
  }
  for (var i = 0; i < dl.length; i++) fire(dl[i]);
  var origPush = dl.push;
  dl.push = function () {
    for (var i = 0; i < arguments.length; i++) fire(arguments[i]);
    return origPush.apply(dl, arguments);
  };
  if (typeof w.gtag !== 'function') { w.gtag = function () { dl.push(arguments); }; }
  w.google_tag_manager = w.google_tag_manager || {};
})();
