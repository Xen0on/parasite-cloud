# Third-party filter lists

Parasite Cloud bundles rules and cosmetic selectors **converted from** the public filter lists below.
The conversion is done offline by `tools/build-lists.js`; the extension itself never downloads anything.

| List | What we use | Licence | Source |
|------|-------------|---------|--------|
| EasyList | network + site-specific cosmetic filters | CC BY-SA 3.0 / GPLv3 (dual) | https://easylist.to/ |
| EasyPrivacy | network filters | CC BY-SA 3.0 / GPLv3 (dual) | https://easylist.to/ |
| Peter Lowe's Ad and tracking server list | host list | free to use, attribution appreciated | https://pgl.yoyo.org/adservers/ |
| URLhaus malware filter (malware-filter) | host / URL list | CC0 1.0 | https://gitlab.com/malware-filter/urlhaus-filter |
| StevenBlack unified hosts | host list (adware, malware), third-party use only | MIT | https://github.com/StevenBlack/hosts |
| EasyList Polish | network + site-specific cosmetic filters, merged into the EasyList ruleset | CC BY-SA 3.0 / GPLv3 (dual), as stated in the list's header (`! Licence: https://easylist.to/pages/licence.html`) | https://github.com/easylistpolish/easylistpolish , download https://easylist-downloads.adblockplus.org/easylistpolish.txt |
| Fanboy's Annoyance List | network + cosmetic filters, **without** its EasyList Cookie sections and without any filter mentioning cookies / consent; own "Annoyances" ruleset | CC BY-SA 3.0 / GPLv3 (dual): built from `fanboy-addon/` in the EasyList repository, header `! Licence: https://easylist.to/pages/licence.html` | https://easylist.to/easylist/fanboy-annoyance.txt , https://github.com/easylist/easylist |
| CERT Polska warning list ("Lista ostrzeżeń", hole.cert.pl) | domain list (phishing, fake shops and banks), merged into the "Malware + phishing" ruleset, blocks the page itself too | CERT Polska terms: may be used by anyone for any purpose, including commercial; no warranty; attribution not required; NASK / CERT Polska names and logos must not be used in a misleading way | https://cert.pl/en/warning-list/ , download https://hole.cert.pl/domains/v2/domains.txt |

Fetched: EasyList Polish 2026-12-18 (version 202612181452), Fanboy's Annoyance List 2026-12-18 (version 202612181458),
CERT Polska warning list 2026-12-18 (132,208 domains, newest entry 14:49 UTC). The other lists: 2026-12-12.

The extension's own code is under the **GNU General Public License, version 3** (see `LICENSE`).

The converted files (`rulesets/*.json`, `cosmetic/*.json`, `cosmetic-*.json`) are adaptations of EasyList / EasyPrivacy /
EasyList Polish / Fanboy's Annoyance List. Like the
originals they are dual-licensed: **GPLv3** or **CC BY-SA 3.0** (https://creativecommons.org/licenses/by-sa/3.0/),
at your choice, with attribution to the EasyList authors. Inside this extension they are used under GPLv3.

## Fonts

All under the **SIL Open Font License 1.1**, unmodified, each with its licence text next to it:

* **Audiowide** (`fonts/Audiowide-Regular.ttf`), Copyright (c) 2012 Brian J. Bonislawsky DBA Astigmatic: popup and welcome page.
* **Varela Round** (`fonts/VarelaRound-Regular.ttf`), Copyright 2023 The Varela Round Project Authors: popup and welcome page.
* **Share Tech Mono** (`ShareTechMono-Regular.ttf`), Copyright (c) 2012 Carrois Type Design, Ralph du Carrois: only the
  older popup looks in `ui-variants/`; not in the package unless one of them is active.

## Deliberately NOT used

* **NextDNS CNAME-cloaking blocklist (MIT)** — technically fine, but useless in Chrome: it lists CNAME *targets*, and extensions only see the first-party hostname, never the CNAME it resolves to.
* **Frogeye first-party tracker lists** — the data has no explicit licence.
* **Official Polish Filters (MajkiIT)** — CC BY-NC-SA 4.0 (non-commercial). Do not add it if the extension is
  ever monetised. Fine for a strictly non-commercial release. EasyList Polish (above) is used instead.
* **EasyList Cookie List** (also inside Fanboy's Annoyance List) — hiding cookie notices instead of rejecting them
  would defeat `consent.js` and can leave pages scroll-locked.
* **Fanboy's Annoyance List from secure.fanboy.co.nz** — same filters, but that copy's header says CC BY 3.0; the
  easylist.to copy is used so the licence is the same as EasyList's.
* **uBlock Origin filter lists** — GPLv3. Compatible now that the extension itself is GPLv3, but not used so far.
* **AdGuard filters** — GPLv3 / mixed terms; check each list separately before adding one.

Check the licence of any list **before** adding it to `SOURCES` in `tools/build-lists.js`.

## Updating

```
node tools/build-lists.js --fetch     # re-download the lists and regenerate rulesets/ and cosmetic/
node tools/build-rules.js             # regenerate the curated ruleset (rules.json) from rules.source.json
npm test
```

The lists change daily; a store release should be rebuilt at least monthly. The CERT Polska list changes every few
minutes (about 900 new domains a day) and is used only as a snapshot: a build protects against the domains known that day,
not against newer ones.

---

## StevenBlack/hosts — MIT licence text

```
The MIT License (MIT)

Copyright © 2023 Steven Black

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the “Software”), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

```
