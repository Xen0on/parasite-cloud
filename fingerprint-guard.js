/**
 * PARASITE CLOUD - FINGERPRINT GUARD  ("light" design)
 * Runs in MAIN world, in every frame, at document_start
 *
 * Protected surfaces (noise only — nothing a script could cross-check against a Worker):
 *  - Canvas 2D / WebGL canvas export (toDataURL, toBlob) and getImageData — small canvases only
 *  - WebGL readPixels (small RGBA readbacks)
 *  - AudioBuffer (getChannelData, copyFromChannel) and AnalyserNode float data
 *  - navigator.globalPrivacyControl = true (GPC signal)
 *
 * Deliberately NOT done (measured with CreepJS, see e2e/11-guard-variants.js):
 *  - no Function.prototype.toString patch: a Proxy there alone costs +20 points on CreepJS' "stealth" score
 *  - no spoofing of hardwareConcurrency / screen depth / WebGL vendor+renderer: those are visible from
 *    Workers too, so the mismatch is a tell-tale that bot protection (DataDome, PerimeterX...) looks for
 *
 * Design rules:
 *  - Noise is deterministic per page load (same input -> same output), so scripts that
 *    render twice and compare cannot detect the tampering.
 *  - Noise only touches pixels that survive a premultiplied-alpha round trip (opaque
 *    pixels, or alpha for translucent ones) — transparent pixels would silently drop it.
 *  - Patched functions are Proxies of the NATIVE function: the engine itself reports
 *    "[native code]", name / length / missing prototype stay intact.
 *  - Fingerprinting canvases are small; rendering canvases (video, maps, games) are
 *    large and are never touched, so there is no CPU cost on heavy pages.
 *  - The background leaves this script out on sites where the user switched it off, and on sites that answered
 *    with a bot check, because any tampering can trip those. No site is excluded by default.
 */
(function () {
  'use strict';

  const guardKey = Symbol.for('__pG');
  if (window[guardKey]) return;
  Object.defineProperty(window, guardKey, { value: true, enumerable: false });

  // ─── seed + PRNG (per page load) ───
  const seedBuf = new Uint32Array(1);
  crypto.getRandomValues(seedBuf);
  const SEED = seedBuf[0] >>> 0;

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // wrap(orig) returns the replacement as a method-shorthand function (uses `this` and `arguments`).
  // The installed function is a Proxy around the native one, so toString/name/length/prototype stay native.
  function patchMethod(proto, name, wrap) {
    try {
      const desc = Object.getOwnPropertyDescriptor(proto, name);
      if (!desc || typeof desc.value !== 'function') return;
      const orig = desc.value;
      const impl = wrap(orig);
      const proxy = new Proxy(orig, { apply(target, thisArg, args) { return Reflect.apply(impl, thisArg, args); } });
      Object.defineProperty(proto, name, { ...desc, value: proxy });
    } catch (e) { /* surface missing in this browser */ }
  }

  // ─────────────────────────────────────────────────────────────
  // CANVAS
  // ─────────────────────────────────────────────────────────────
  const MAX_FP_PIXELS = 500 * 200;
  const isFpSize = (w, h) => w > 0 && h > 0 && (w * h) <= MAX_FP_PIXELS;

  // Flip the lowest bit of up to 16 pixels, chosen pseudo-randomly. Skips transparent pixels.
  function applyNoise(data, w, h) {
    const pixels = data.length >> 2;
    if (pixels === 0) return;
    const rnd = mulberry32(SEED ^ Math.imul(w | 0, 73856093) ^ Math.imul(h | 0, 19349663));
    const target = Math.min(16, pixels);
    let applied = 0;

    function tweak(p) {
      const i = p * 4;
      const a = data[i + 3];
      if (a === 0) return false;                       // would be lost on re-export
      if (a === 255) data[i + ((rnd() * 3) | 0)] ^= 1; // opaque: flip a colour channel LSB
      else data[i + 3] = a > 127 ? a - 1 : a + 1;      // translucent: nudge alpha
      return true;
    }

    for (let k = 0; k < target * 4 && applied < target; k++) {
      if (tweak((rnd() * pixels) | 0)) applied++;
    }
    if (applied < target) {                            // sparse canvas: scan for opaque pixels
      const start = (rnd() * pixels) | 0;
      for (let t = 0; t < pixels && applied < target; t++) {
        if (tweak((start + t) % pixels)) applied++;
      }
    }
  }

  const canvas2d = new WeakSet();
  const canvasGl = new WeakSet();
  const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  const origToBlob = HTMLCanvasElement.prototype.toBlob;

  patchMethod(HTMLCanvasElement.prototype, 'getContext', (orig) => ({
    getContext(type) {
      const ctx = orig.apply(this, arguments);
      if (ctx) {
        if (type === '2d') canvas2d.add(this);
        else if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') canvasGl.add(this);
      }
      return ctx;
    }
  }).getContext);

  patchMethod(CanvasRenderingContext2D.prototype, 'getImageData', (orig) => ({
    getImageData(sx, sy, sw, sh) {
      const imageData = orig.apply(this, arguments);
      if (isFpSize(sw | 0, sh | 0)) applyNoise(imageData.data, sw | 0, sh | 0);
      return imageData;
    }
  }).getImageData);

  // Noised copy of a small canvas; the original is never modified.
  function noisedClone(src) {
    try {
      const w = src.width, h = src.height;
      let imageData;
      if (canvas2d.has(src)) {
        imageData = origGetImageData.call(origGetContext.call(src, '2d'), 0, 0, w, h);
      } else if (canvasGl.has(src)) {
        const t = document.createElement('canvas');
        t.width = w; t.height = h;
        const tctx = origGetContext.call(t, '2d');
        tctx.drawImage(src, 0, 0);
        imageData = origGetImageData.call(tctx, 0, 0, w, h);
      } else {
        return null;                                   // never create a context on the page's behalf
      }
      applyNoise(imageData.data, w, h);
      const out = document.createElement('canvas');
      out.width = w; out.height = h;
      origGetContext.call(out, '2d').putImageData(imageData, 0, 0);
      return out;
    } catch (e) {
      return null;                                     // tainted canvas etc. -> fall back to original
    }
  }

  patchMethod(HTMLCanvasElement.prototype, 'toDataURL', (orig) => ({
    toDataURL() {
      if (isFpSize(this.width, this.height)) {
        const clone = noisedClone(this);
        if (clone) return origToDataURL.apply(clone, arguments);
      }
      return orig.apply(this, arguments);
    }
  }).toDataURL);

  patchMethod(HTMLCanvasElement.prototype, 'toBlob', (orig) => ({
    toBlob() {
      if (isFpSize(this.width, this.height)) {
        const clone = noisedClone(this);
        if (clone) return origToBlob.apply(clone, arguments);
      }
      return orig.apply(this, arguments);
    }
  }).toBlob);

  // WebGL readPixels is the other classic way to hash a rendering: noise small RGBA readbacks
  for (const Ctx of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!Ctx) continue;
    patchMethod(Ctx.prototype, 'readPixels', (orig) => ({
      readPixels(x, y, w, h, format, type, pixels) {
        const r = orig.apply(this, arguments);
        if (format === 6408 && type === 5121 && pixels && pixels.length &&   // RGBA / UNSIGNED_BYTE
            (pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray) && isFpSize(w, h)) {
          applyNoise(pixels, w, h);
        }
        return r;
      }
    }).readPixels);
  }

  // ─────────────────────────────────────────────────────────────
  // AUDIO — fingerprint buffers are ~44k samples; skip big (real playback) buffers
  // ─────────────────────────────────────────────────────────────
  const AUDIO_MAX_SAMPLES = 1 << 18;
  const audioFactor = (salt) => 1 + (mulberry32(SEED ^ Math.imul(salt + 1, 2654435761))() - 0.5) * 2e-6;

  function scaleSamples(arr, salt) {
    const f = audioFactor(salt);
    for (let i = 0; i < arr.length; i++) arr[i] *= f;
  }

  if (window.AudioBuffer) {
    const noised = new WeakMap();   // AudioBuffer -> Set(channel)
    patchMethod(AudioBuffer.prototype, 'getChannelData', (orig) => ({
      getChannelData(channel) {
        const data = orig.apply(this, arguments);
        if (data.length <= AUDIO_MAX_SAMPLES) {
          let done = noised.get(this);
          if (!done) { done = new Set(); noised.set(this, done); }
          if (!done.has(channel)) { done.add(channel); scaleSamples(data, channel | 0); }
        }
        return data;
      }
    }).getChannelData);

    patchMethod(AudioBuffer.prototype, 'copyFromChannel', (orig) => ({
      copyFromChannel(dest, channel) {
        const r = orig.apply(this, arguments);
        const done = noised.get(this);
        if (dest && dest.length <= AUDIO_MAX_SAMPLES && !(done && done.has(channel))) {
          scaleSamples(dest, channel | 0);
        }
        return r;
      }
    }).copyFromChannel);
  }

  if (window.AnalyserNode) {
    patchMethod(AnalyserNode.prototype, 'getFloatFrequencyData', (orig) => ({
      getFloatFrequencyData(array) {
        const r = orig.apply(this, arguments);
        if (array && array.length <= AUDIO_MAX_SAMPLES) {
          const rnd = mulberry32(SEED);
          for (let i = 0; i < array.length; i++) array[i] += (rnd() - 0.5) * 0.002;
        }
        return r;
      }
    }).getFloatFrequencyData);

    patchMethod(AnalyserNode.prototype, 'getFloatTimeDomainData', (orig) => ({
      getFloatTimeDomainData(array) {
        const r = orig.apply(this, arguments);
        if (array && array.length <= AUDIO_MAX_SAMPLES) scaleSamples(array, 7);
        return r;
      }
    }).getFloatTimeDomainData);
  }

  // ─────────────────────────────────────────────────────────────
  // Global Privacy Control: tell sites (legally meaningful in CA / CO / CT ...) not to sell or share data
  // ─────────────────────────────────────────────────────────────
  try {
    if (!('globalPrivacyControl' in Navigator.prototype)) {
      Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
        get: Object.getOwnPropertyDescriptor({ get globalPrivacyControl() { return true; } }, 'globalPrivacyControl').get,
        enumerable: true, configurable: true
      });
    }
  } catch (e) { /* ignore */ }
})();
