// PARASITE CLOUD - CSS selector safety helpers
// Shared by background.js (importScripts) and tools/build-lists.js (require).
//
// Why: all site selectors are injected as one stylesheet. A selector with an unbalanced "(" or
// "[" or quote makes the CSS parser swallow the NEXT rule too, so we only ship balanced ones.
(function (root) {
  function isSafeSelector(s) {
    if (typeof s !== 'string' || s.length === 0 || s.length > 300) return false;
    if (/[{};<>@\n\r]/.test(s.replace(/>/g, ''))) return false;   // '>' is a legal combinator
    let paren = 0, bracket = 0, quote = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') { i++; continue; }                          // escaped char
      if (quote) { if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === '(') paren++;
      else if (c === ')') { if (--paren < 0) return false; }
      else if (c === '[') bracket++;
      else if (c === ']') { if (--bracket < 0) return false; }
    }
    return paren === 0 && bracket === 0 && !quote;
  }

  const api = { isSafeSelector };
  root.PC_SELECTORS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
