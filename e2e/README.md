# Real-Chrome tests

These start a **throw-away Chrome profile** (never yours) with the unpacked extension loaded, via puppeteer-core.

```
cd e2e && npm install            # only puppeteer-core, no browser download
set CHROME_PATH=...              # optional, default: C:/Program Files/Google/Chrome/Application/chrome.exe
node 01-load.js                  # extension loads, all rulesets enabled, scripts registered
node 02-rules.js                 # test/test-rules.js cases + 2000 sampled rules vs Chrome's REAL DNR engine (testMatchOutcome)
node 03-features.js              # guard (main + iframe), GPC, whitelist, pause, cosmetic, GA/GTM stubs, stats
node 04-sites.js base            # 36 real sites WITHOUT the extension -> results-base.json
node 04-sites.js ext             # ... and WITH it                       -> results-ext.json (+ shots/)
node 04-analyze.js               # side-by-side: blocked, page text drop, visible cookie banners, flags
node 05-placeholders.js          # finds empty ad-slot placeholders that survive
node 06-zapper.js                # element picker (hover/click/Enter/Esc/arrows/S), persistence, popup tools, list toggles, pause 1h
```

HEADFUL=1 node 07-popup.js       # toolbar popup: configuration, the real popup's size, nothing cut off (size checks need a real screen)
node 08-site-debug.js <url>      # one site: what we block there, which RULE did it, does the page still work
node 09b-tamper-detail.js        # CreepJS verdicts (stealth %, canvas noise) with and without the extension
node 10-perf.js base & node 10-perf.js ext ; node 10-perf.js compare    # long tasks / FCP / load on 10 heavy sites
node 11-guard-variants.js        # bisect which part of the guard CreepJS notices (injects variants into a clean browser)
node 12-compat.js                # fingerprint guard per site: on by default, user switch, bot-check detection, no false alarms
node 13-live-walls.js            # real bot-protected sites (DataDome / PerimeterX / Cloudflare): is a challenge recognised?
node 14-resources.js base ; node 14-resources.js ext ; node 14-resources.js compare   # CPU time + memory of the whole browser, 10 sites
node 15-hardening.js             # 9.7: dynamic whitelist rules, panel push updates, stats saved on change, generic filters under load, consent scroll lock
node 16-probe.js [ext-only] <url...>   # one or more sites over time: bot wall? cookie banner still visible? what did consent.js do
node shot-store.js               # Chrome Web Store graphics -> ../store/ (4 screenshots 1280x800 + promo tile 440x280)
HEADFUL=1 ...                    # any script: visible window instead of headless

Needs network. Results vary a little between runs (ads and timers), so compare trends, not single numbers.
