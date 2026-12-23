// Parasite Cloud - neutered Google Analytics (ga.js / _gaq). No network, no tracking.
(function () {
  'use strict';
  var w = window;
  var noop = function () {};
  var tracker = new Proxy({}, { get: function () { return noop; } });
  var gat = { _getTracker: function () { return tracker; }, _createTracker: function () { return tracker; }, _anonymizeIp: noop };
  w._gat = gat;
  var q = w._gaq || [];
  w._gaq = { push: function () {
    for (var i = 0; i < arguments.length; i++) {
      if (typeof arguments[i] === 'function') { try { arguments[i](); } catch (e) {} }
    }
    return 0;
  } };
  for (var i = 0; i < q.length; i++) { try { w._gaq.push(q[i]); } catch (e) {} }
})();
