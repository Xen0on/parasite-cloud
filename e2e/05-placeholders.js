// Find visible "empty ad slot" labels (REKLAMA / Advertisement ...) that survive with the extension on.
const { launch, sleep } = require('./common');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
const SITES = ['https://www.onet.pl/', 'https://www.wp.pl/', 'https://www.interia.pl/', 'https://www.gazeta.pl/', 'https://tvn24.pl/', 'https://www.olx.pl/',
  'https://www.theguardian.com/international', 'https://edition.cnn.com/', 'https://www.dailymail.co.uk/home/index.html', 'https://www.bbc.com/news', 'https://www.espn.com/', 'https://www.foxnews.com/'];
(async () => {
  const { browser } = await launch();
  await sleep(4000);
  for (const url of SITES) {
    const page = await browser.newPage();
    await page.setUserAgent(UA); await page.setViewport({ width: 1280, height: 900 });
    try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }); await sleep(9000); } catch (e) {}
    const found = await page.evaluate(() => {
      const re = /^(reklama|advertisement|ad|anzeige|publicité|sponsored|advertisment|miejsce na reklamę)$/i;
      const out = [];
      for (const el of document.querySelectorAll('body *')) {
        if (el.children.length) continue;
        const txt = (el.textContent || '').trim();
        if (!re.test(txt)) continue;
        const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        if (!r.width || cs.display === 'none' || cs.visibility === 'hidden') continue;
        // climb to the biggest ancestor that is still mostly "just the label" (a slot wrapper)
        let slot = el, chain = [];
        for (let i = 0; i < 6 && slot.parentElement; i++) {
          const p = slot.parentElement; const pr = p.getBoundingClientRect();
          if ((p.innerText || '').trim().length > 40) break;
          slot = p; chain.push(`${p.tagName.toLowerCase()}${p.id ? '#' + p.id : ''}${p.className && typeof p.className === 'string' ? '.' + p.className.trim().split(/\s+/).slice(0, 3).join('.') : ''}`);
        }
        const sr = slot.getBoundingClientRect();
        out.push({ label: txt, slotH: Math.round(sr.height), slotW: Math.round(sr.width), chain: chain.slice(0, 4) });
        if (out.length >= 4) break;
      }
      return out;
    });
    console.log(new URL(url).hostname, JSON.stringify(found));
    await page.close();
  }
  await browser.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
