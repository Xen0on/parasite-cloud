/**
 * Fake chrome.* environment that runs the REAL background.js in a vm. Used by test-background.js
 * and test-background-restart.js.   makeEnv(preLocal) -> { call, chrome, store, ... }
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const vm = require('vm');

function makeEnv(preLocal = {}, { debugApi = false } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const store = { local: JSON.parse(JSON.stringify(preLocal)), session: {} };
  const sessionRules = [];                  // leftovers from versions before 9.7
  const dynamicRules = [];                  // whitelist allow rules
  const broadcasts = [];                    // chrome.runtime.sendMessage from the background (to extension pages)
  const incognitoIds = new Set();           // tab ids that are in a private window
  const registered = [];
  const enabledRulesets = new Set();
  const sent = [];
  const cssCalls = [];
  const removedCss = [];
  const executed = [];
  const reloads = [];
  const alarms = {};
  const tabUrls = {};                       // tabId -> url (default: https://shop.example.com/page)
  const listeners = { message: null, updated: [], alarm: [], removed: [], created: [], matched: [] };
  const state = { failCss: false, failExecute: false, dynamicWrites: 0 };

  const area = (name) => ({
    get: async (keys) => {
      const out = {};
      for (const k of [].concat(keys)) if (k in store[name]) out[k] = store[name][k];
      return out;
    },
    set: async (obj) => { Object.assign(store[name], JSON.parse(JSON.stringify(obj))); },
    remove: async (keys) => { for (const k of [].concat(keys)) delete store[name][k]; }
  });

  const ev = () => ({ addListener() {} });
  const chrome = {
    runtime: {
      id: 'test-ext',
      getManifest: () => manifest,
      getURL: (p) => 'file:///' + path.join(ROOT, p).replace(/\\/g, '/'),
      onMessage: { addListener: (fn) => { listeners.message = fn; } },
      onInstalled: ev(), onStartup: ev(),
      sendMessage: async (m) => { broadcasts.push(m); }
    },
    storage: { local: area('local'), session: area('session') },
    alarms: {
      create: (name, info) => { alarms[name] = info; },
      clear: (name) => { delete alarms[name]; },
      onAlarm: { addListener: (fn) => { listeners.alarm.push(fn); } }
    },
    tabs: {
      onRemoved: { addListener: (fn) => { listeners.removed.push(fn); } }, onCreated: { addListener: (fn) => { listeners.created.push(fn); } },
      query: async () => [...incognitoIds].map(id => ({ id, incognito: true })),
      onUpdated: { addListener: (fn) => { listeners.updated.push(fn); } }, onActivated: ev(),
      get: async (id) => ({ id, url: tabUrls[id] || 'https://shop.example.com/page', incognito: incognitoIds.has(id) }),
      sendMessage: async (id, msg) => { sent.push({ id, msg }); },
      reload: async (id) => { reloads.push(id); },
      create() {}
    },
    action: { setBadgeBackgroundColor: async () => {} },
    scripting: {
      insertCSS: async (opts) => { if (state.failCss) throw new Error('no'); cssCalls.push(opts); },
      removeCSS: async (opts) => { removedCss.push(opts); },
      executeScript: async (opts) => { if (state.failExecute) throw new Error('no'); executed.push(opts); },
      getRegisteredContentScripts: async () => JSON.parse(JSON.stringify(registered)),
      registerContentScripts: async (defs) => { registered.push(...JSON.parse(JSON.stringify(defs))); },
      unregisterContentScripts: async ({ ids }) => {
        for (const id of ids) { const i = registered.findIndex(r => r.id === id); if (i >= 0) registered.splice(i, 1); }
      }
    },
    declarativeNetRequest: {
      // no onRuleMatchedDebug => behaves like a store (packed) build; debugApi: true = unpacked (developer mode)
      ...(debugApi ? { onRuleMatchedDebug: { addListener: (fn) => { listeners.matched.push(fn); } } } : {}),
      updateEnabledRulesets: async ({ enableRulesetIds = [], disableRulesetIds = [] }) => {
        enableRulesetIds.forEach(i => enabledRulesets.add(i));
        disableRulesetIds.forEach(i => enabledRulesets.delete(i));
      },
      getEnabledRulesets: async () => [...enabledRulesets],
      getSessionRules: async () => sessionRules.slice(),
      updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
        for (const id of removeRuleIds) { const i = sessionRules.findIndex(r => r.id === id); if (i >= 0) sessionRules.splice(i, 1); }
        sessionRules.push(...addRules);
      },
      getDynamicRules: async () => dynamicRules.slice(),
      updateDynamicRules: async ({ removeRuleIds = [], addRules = [] }) => {
        state.dynamicWrites++;
        for (const id of removeRuleIds) { const i = dynamicRules.findIndex(r => r.id === id); if (i >= 0) dynamicRules.splice(i, 1); }
        dynamicRules.push(...addRules);
      },
      setExtensionActionOptions: async () => {},
      getMatchedRules: async () => ({ rulesMatchedInfo: [] })
    }
  };

  const ctx = {
    chrome, console: { log() {}, error: console.error, warn() {}, debug() {} }, setTimeout, clearTimeout,
    fetch: async (url) => ({ json: async () => JSON.parse(fs.readFileSync(url.replace('file:///', ''), 'utf8')) }),
    URL, Promise, Object, JSON, Math, Date, Set, Map, Array, Number, String, Proxy, Error
  };
  ctx.self = ctx;
  ctx.importScripts = (...files) => files.forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx));
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), ctx);

  // default sender = one of the extension's own pages (the toolbar popup)
  const PANEL = { id: 'test-ext', url: chrome.runtime.getURL('popup.html') };
  const call = (msg, sender = PANEL) =>
    new Promise((resolve) => {
      const keep = listeners.message(msg, sender, resolve);
      if (!keep) resolve('<not handled>');
    });

  const runInBackground = (expr) => vm.runInContext(expr, ctx);

  return { runInBackground, manifest, store, sessionRules, dynamicRules, broadcasts, incognitoIds, registered, enabledRulesets, sent, cssCalls, removedCss, executed, reloads, alarms, tabUrls, listeners, state, chrome, ctx, call };
}

module.exports = { makeEnv };
