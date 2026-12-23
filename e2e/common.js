const puppeteer = require('puppeteer-core');
const os = require('os'), path = require('path'), fs = require('fs');

const EXT = path.resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// Launch a throw-away Chrome (temp profile, never the user's) with the extension loaded.
async function launch({ withExtension = true, headless = true } = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-e2e-'));
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless, pipe: true,
    ...(withExtension ? { enableExtensions: [EXT] } : {}),
    userDataDir,
    ...(process.env.HEADFUL ? { headless: false, ignoreDefaultArgs: ['--enable-automation'] } : {}),
    args: ['--no-first-run', '--no-default-browser-check', '--window-size=1280,900', ...(process.env.HEADFUL ? ['--disable-blink-features=AutomationControlled'] : [])]
  });
  let sw = null, extId = null;
  if (withExtension) {
    const target = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().includes('background.js'), { timeout: 30000 });
    sw = await target.worker();
    extId = new URL(target.url()).host;
  }
  return { browser, sw, extId, userDataDir };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
module.exports = { launch, sleep, EXT, puppeteer };
