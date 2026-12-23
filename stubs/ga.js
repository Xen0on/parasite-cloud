// Parasite Cloud - neutered Google Analytics (analytics.js). No network, no tracking.
(function () {
  'use strict';
  var w = window;
  var noop = function () {};
  var tracker = {
    get: function () { return undefined; }, set: noop, send: noop, require: noop,
    provide: noop, remove: noop, name: 't0'
  };
  var queued = (w.ga && w.ga.q) || [];
  function ga() {
    var args = Array.prototype.slice.call(arguments);
    var last = args[args.length - 1];
    if (typeof last === 'function') { try { last(tracker); } catch (e) {} }
    else if (args[0] && typeof args[0] === 'object' && typeof args[0].hitCallback === 'function') {
      try { args[0].hitCallback(); } catch (e) {}
    }
  }
  ga.create = function () { return tracker; };
  ga.getByName = function () { return tracker; };
  ga.getAll = function () { return [tracker]; };
  ga.remove = noop;
  ga.loaded = true;
  w.GoogleAnalyticsObject = 'ga';
  w.ga = ga;
  for (var i = 0; i < queued.length; i++) { try { ga.apply(null, queued[i]); } catch (e) {} }
})();
