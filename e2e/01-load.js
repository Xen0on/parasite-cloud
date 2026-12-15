// Step 1: does the extension load in real Chrome, with all rulesets and scripts?
const { launch } = require('./common');
(async () => {
  const { browser, sw, extId } = await launch();
  const info = await sw.evaluate(async () => {
    const out = {
      version: chrome.runtime.getManifest().version,
      enabledRulesets: await chrome.declarativeNetRequest.getEnabledRulesets(),
      availableStaticRules: await chrome.declarativeNetRequest.getAvailableStaticRuleCount(),
      scripts: (await chrome.scripting.getRegisteredContentScripts()).map(s => `${s.id}:${s.world || 'ISOLATED'}`),
      hasDebugApi: !!chrome.declarativeNetRequest.onRuleMatchedDebug
    };
    try { out.guaranteed = chrome.declarativeNetRequest.GUARANTEED_MINIMUM_STATIC_RULES; } catch (e) {}
    return out;
  });
  console.log(JSON.stringify({ extId, ...info }, null, 1));
  await browser.close();
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
