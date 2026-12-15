// PARASITE CLOUD - URL CATEGORY PATTERNS
// Shared by background.js (importScripts) and tools/build-rules.js (require).
(function (root) {
  const CATEGORY_PATTERNS = {
    ads: [
      'doubleclick', 'googlesyndication', 'googleadservices', 'adservice.google',
      'criteo', 'taboola', 'outbrain', 'adnxs', 'appnexus', 'amazon-adsystem',
      'adsrvr', 'thetradedesk', 'pubmatic', 'openx', 'rubiconproject', 'adform',
      'adroll', 'mgid', 'revcontent', 'sharethrough', 'triplelift', 'yieldmo',
      'bidswitch', 'smartadserver', 'spotx', 'teads', 'gemius', 'adocean',
      'adfox', 'yandex.ru/ad', 'mail.ru/ad', 'propellerads', 'popads',
      'popcash', 'exoclick', 'trafficjunky', '2mdn.net', 'flashtalking',
      'advertising.com', 'aolcloud', 'adtarget', 'adhigh'
    ],
    recorders: [
      'hotjar', 'mouseflow', 'fullstory', 'logrocket', 'clarity.ms',
      'smartlook', 'inspectlet', 'crazyegg', 'luckyorange', 'clicktale',
      'sessioncam', 'quantummetric', 'contentsquare', 'glassbox', 'decibel',
      'heap.io', 'uxcam', 'pendo.io', 'walkme', 'whatfix', 'appcues'
    ],
    fingerprint: [
      'fingerprintjs', 'fpjscdn', 'sift.com', 'siftscience', 'threatmetrix',
      'perimeterx', 'px-cdn', 'px-cloud', 'forter', 'riskified', 'signifyd',
      'kount', 'iovation', 'castle.io', 'datadome', 'imperva', 'augur.io',
      'sardine.ai', 'neustar.biz'
    ],
    social: [
      'facebook.com/tr', 'connect.facebook', 'pixel.facebook', 'an.facebook',
      'analytics.tiktok', 'analytics-sg.tiktok', 'mssdk.bytedance',
      'ads-twitter', 'analytics.twitter',
      'linkedin.com/li', 'px.ads.linkedin', 'snap.licdn',
      'pinterest.com/ct', 'trk.pinterest', 'log.pinterest',
      'tr.snapchat', 'sc-static.net',
      'alb.reddit.com', 'events.reddit'
    ],
    analytics: [
      'google-analytics', 'googletagmanager', 'segment.com', 'segment.io',
      'mixpanel', 'amplitude', 'heapanalytics', 'hubspot',
      'kissmetrics', 'newrelic', 'datadoghq', 'sentry.io',
      'adobedtm', 'omtrdc.net', 'demdex', 'marketo', 'pardot',
      'salesmanago', 'eloqua', 'bluekai', 'krxd', 'liveramp',
      'bat.bing.com', 'dc.services.visualstudio',
      'quantserve', 'parsely.com', 'chartbeat', 'fathom.com'
    ],
    // push-notification prompts and newsletter overlays. Consent platforms and support chats are not
    // blocked (see DROP in tools/build-rules.js), so they are not listed here either.
    popups: [
      'onesignal', 'pushcrew', 'pushengage', 'cleverpush',
      'optinmonster', 'privy.com', 'sumo.com', 'sumome', 'sleeknote', 'wisepops', 'justuno'
    ],
    miners: [
      'coinhive', 'coin-hive', 'cryptoloot', 'jsecoin', 'webmr.eu',
      'minero.cc', 'afminer', 'ppoi.org', 'monerominer', 'coinblind',
      'cryptonight', 'deepminer', 'authedmine', 'crypto-loot',
      'coinimp', 'classicmine', 'minegate'
    ]
  };

  // Order matters: first match wins
  const CATEGORY_ORDER = ['miners', 'fingerprint', 'recorders', 'social', 'ads', 'popups', 'analytics'];

  const CATEGORY_REGEX = {};
  for (const cat of CATEGORY_ORDER) {
    const escaped = CATEGORY_PATTERNS[cat].map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    CATEGORY_REGEX[cat] = new RegExp(escaped.join('|'), 'i');
  }

  function categorizeUrl(url) {
    if (!url || typeof url !== 'string') return 'trackers';
    for (const cat of CATEGORY_ORDER) {
      if (CATEGORY_REGEX[cat].test(url)) return cat;
    }
    return 'trackers';
  }

  const api = { categorizeUrl };
  root.PC_CATEGORIES = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
