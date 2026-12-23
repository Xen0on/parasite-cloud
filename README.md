# Parasite Cloud ☁️🦠

A little anti-tracker for Chrome, Brave and Edge. It blocks ads, trackers and fingerprinting, clicks "reject" on
cookie banners for you, and never sends anything anywhere. 💚

![The Parasite Cloud orb: polished metal, a pale glass screen with the number of blocked requests, and metal buttons](store/screenshot-1-orb.png)

## hi, this is how it happened 👋

I'm Martix. This started as an art project, not as software.

In 2025 I was working on [5 Petaflops Against Empire](https://www.medialab-matadero.es/en/activities/martix-navrot-5-petaflops-against-empire)
with the Error 417 Expectation Failed Foundation and Medialab Matadero in Madrid. It was a series of speculative
prototypes about taking computing power back. I imagined the people living in a concrete apartment block
taking back the power that ads steal from them. 🏢

![5 Petaflops Against Empire: a grumpy metal cloud with horns, a metal orb with a green core, and a GPU cloud window struck by red lightning](store/5-petaflops-against-empire.png)

The cloud and the metal orb come from that project too.

In the end I made an anti-tracker out of it instead. 🛡️ The original idea was one big speculation, and technically it
just isn't doable right now. Blocking the trackers was the part I could actually build, so that's what you're looking
at.

What it does while you browse:

- 🚫 stops requests to ad networks, trackers, session recorders, crypto miners and known malware servers before they
  leave your browser (about 18,000 rules)
- 🧹 hides the empty boxes the blocked ads leave behind
- 🍪 clicks "reject all" on cookie banners, and hides the ones that can't be rejected. It never clicks "accept"
- 🫥 adds a bit of noise to canvas and audio readouts, so it's harder to recognise your browser by its fingerprint
- 🔗 cuts tracking codes like `utm_source`, `fbclid` and `gclid` off the links you open
- 🎯 lets you click anything on a page and hide it for good
- 📊 counts what it blocked and shows you in the orb

If a site breaks, or only lets you in with ads on, click **Whitelist this site** in the orb and reload the page. That
switches everything off for that one site.

## note 🫶

I'm an artist working with code, usually doing game art or 3D. I built this together with AI and learned a lot along the
way. It took me around a year. Privacy is a new field of interest for me too.

Now I want to give it to the community. 🎁 It's open source, so you can take it further: fix it, fork it, add filter
lists, draw new skins for the orb. Issues and pull requests are very welcome. 💌

If you like it, you can leave a tip on [Ko-fi](https://ko-fi.com/martixnavrot). ☕💚 For collaborations, commissions or
licensing, write to me: [martixnavrot.com](https://www.martixnavrot.com).

If you want to see what I make next, follow me on Instagram: [@xen0oon](https://www.instagram.com/xen0oon/). 📸

## Install 📦

You don't need Git or any developer tools.

1. Download [the zip](https://github.com/Xen0on/parasite-cloud/archive/refs/heads/main.zip). It's the same file you get
   from the green **Code → Download ZIP** button at the top of this page.
2. Unzip it into a folder you will keep. The extension runs from that folder: if you delete it, the extension is gone.
3. In Chrome, open `chrome://extensions` (Brave: `brave://extensions`, Edge: `edge://extensions`).
4. Switch on **Developer mode** in the top right corner.
5. Click **Load unpacked** and choose the folder `parasite-cloud-main`, the one with `manifest.json` in it.
6. Click the puzzle icon in the toolbar and pin Parasite Cloud. Clicking its icon opens the orb.

To update: download the new zip, unzip it over the same folder, then press the reload arrow on the Parasite Cloud
card in `chrome://extensions`. Your settings and counters stay.

## The technical version ⚙️

| Feature | How |
|---|---|
| **Network blocking** | ~18,000 `declarativeNetRequest` rules covering 250,000+ hosts: a hand-curated core plus EasyList, EasyList Polish, EasyPrivacy, Fanboy's Annoyances (without its cookie-notice part), Peter Lowe, URLhaus, CERT Polska's warning list and StevenBlack (converted offline, see `THIRD_PARTY_LISTS.md`). Third-party only where possible; consent platforms, bot-protection scripts and support chat widgets are never blocked. |
| **Tracking parameters** | `utm_*`, `fbclid`, `gclid`, `msclkid` ... removed from links by Chrome itself (`queryTransform`). |
| **Cosmetic filters** | Safe generic CSS at `document_start`, ~21,000 per-site selectors from EasyList and EasyList Polish plus ~18,000 from Fanboy's Annoyances (looked up on demand), and 13,000 generic selectors (12,000 more from the annoyances list) applied only when their class / id occurs on the page. The annoyance selectors follow that list's switch. |
| **Cookie banners** | `consent.js` clicks "reject / necessary only" on 15 known consent platforms (incl. shadow DOM and two-step flows) and, generically, in 9 languages, also in dialogs it can only recognise by their text; one without a reject button is hidden; `consent-frame.js` does the same inside Sourcepoint's cross-origin message frame. It never clicks "accept" or "reject and subscribe". |
| **Fingerprint guard** | Noise on canvas, WebGL `readPixels` and audio readouts, plus Global Privacy Control. Deliberately *not* faking hardware values or patching `Function.prototype.toString`: that is what bot protection notices. |
| **Bot-protection friendly** | The guard is on everywhere and can be switched off per site. It switches itself off for a site (30 days) when a DataDome / PerimeterX / Cloudflare challenge page shows up. |
| **Hide an element** | Click any element on a page to hide it for good (per site, undo in the popup). |
| **Controls** | Toolbar popup dashboard: counters, per-site whitelist, pause (or pause for 1 h), switch filter lists on / off, list of hidden elements. |

## Measured behaviour 📏

Measured with the scripts in `e2e/` on 10 heavy sites in a clean Chrome 154 profile (numbers vary run to run):

* known tracker requests that reach the network: **−73%** (Disconnect list used only as a yardstick)
* cookie banners left on screen: none on the 55 pages that opened, out of 68 popular international and Polish pages
  (run of 2026-12-15; the other 13 showed the automated browser a bot check or an ad wall)
* CPU time of the whole browser: about **−7% to −23%**; memory about the same; data transferred about **−20%**
* CreepJS "stealth" score of the fingerprint guard: **0%**, same as a clean browser
* long tasks on the 10 heavy sites, single run of 2026-11-16: 6.3 s without, 5.1 s with the extension; some sites are slower with it (booking.com, reddit.com, amazon.com in that run)

## Build and test 🔧

Needs Node.js 18 or newer. The extension and its build scripts have no dependencies; only the real-Chrome tests in
`e2e/` install one (`puppeteer-core`).

```
node tools/build-rules.js            # rules.source.json -> rules.json + rule-meta.json (curated core)
node tools/build-lists.js [--fetch]  # EasyList & co -> rulesets/, cosmetic/, cosmetic-generic.css
node test/test-rules.js              # all rulesets against a mini DNR engine + structural validity
node test/test-background.js         # background logic against a fake chrome.* API
node test/test-background-restart.js
node tools/package.js                # dist/parasite-cloud-<version>.zip (runtime files only)
cd e2e && npm install && node 01-load.js ...   # real-Chrome tests, see e2e/README.md
```

Shortcuts: `npm run build`, `npm run build:fresh` (re-downloads the lists), `npm test`, `npm run package`.

## File structure 🗂️

```
manifest.json            MV3 config (toolbar popup, DNR rulesets, content scripts)
background.js            service worker: rulesets, stats, whitelist, per-site guard control, user rules
popup.html / .css / .js  the popup dashboard (the orb)
welcome.html, privacy.html   opened after install / privacy policy
fonts/                   Audiowide and Varela Round, with their licences
cosmetic.js              page context + per-site selectors + generic-selector reporting
consent.js               cookie-banner auto-reject
consent-frame.js         ... inside a Sourcepoint consent iframe   (static, all frames, only that frame URL)
challenge.js             bot-check page detector
picker.js                "hide an element" (injected on demand)
fingerprint-guard.js     canvas / audio / readPixels noise + GPC   (registered dynamically, MAIN world)
cosmetic-generic.css     safe generic hide rules                   (registered dynamically)
rules.json, rulesets/    network rules (generated)        cosmetic/, cosmetic-*.json   cosmetic data (generated)
stubs/                   neutered Google Analytics / Tag Manager scripts used as redirect targets
tools/                   build-rules.js, build-lists.js, package.js, use-ui.js   (not packaged)
test/, e2e/              unit tests (fake chrome.* API) and real-Chrome tests    (not packaged)
ui-variants/             saved looks of the popup, switch with tools/use-ui.js   (not packaged)
store/                   Chrome Web Store assets: screenshots, promo tile, icon source, the
                         5 Petaflops Against Empire graphic used in this README   (not packaged)
```

## Privacy 🔒

Nothing is sent anywhere: no telemetry, no remote code. Statistics, whitelist, chosen filter lists and hidden-element
selectors stay in `chrome.storage.local`. See `privacy.html`.

## Licence 📜

Copyright (C) 2025-2026 Martix Navrot and contributors.

The code is open source: you can use it, share it and change it under the terms of the GNU General Public License,
version 3 (see `LICENSE`). If you pass on a changed version, it has to stay under the same licence, with its
source. It comes with no warranty.

The name "Parasite Cloud", the logo and the artwork are not covered by that licence. If you publish a changed version,
give it your own name and icon: see `NAME-AND-ARTWORK.md`.

The bundled filter lists and the fonts keep their own licences: see `THIRD_PARTY_LISTS.md`.
