// Small DSP helpers: pitch-preserving time stretch (WSOLA) and pitch shift (stretch + resample).
// Used for engines whose model has no speed/pitch input (Cilla Mini).
(function (root) {
  "use strict";

  const hannCache = new Map();
  function hann(n) {
    let w = hannCache.get(n);
    if (!w) {
      w = new Float32Array(n);
      for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
      hannCache.set(n, w);
    }
    return w;
  }

  // rate > 1 = faster (shorter), pitch unchanged.
  function timeStretch(x, rate, sr = 24000) {
    if (!x.length || Math.abs(rate - 1) < 0.01) return x;
    const N = Math.round(sr * 0.04) & ~1;   // 40 ms frames
    const Hs = N / 2;
    const tol = Math.round(sr * 0.01);       // +-10 ms search
    const win = hann(N);
    const outLen = Math.floor(x.length / rate);
    const out = new Float32Array(outLen + N);
    const norm = new Float32Array(outLen + N);
    let natural = -1;                        // where the last copied frame "naturally" continues
    for (let k = 0; ; k++) {
      const outPos = k * Hs;
      const ana = Math.round(outPos * rate);
      if (ana + N >= x.length || outPos >= outLen) break;
      let best = ana;
      if (natural >= 0 && natural + Hs < x.length) {
        let bestC = -Infinity;
        const lo = Math.max(0, ana - tol), hi = Math.min(x.length - N - 1, ana + tol);
        for (let d = lo; d <= hi; d += 2) {
          let c = 0;
          for (let i = 0; i < Hs; i += 2) c += x[d + i] * x[natural + i];
          if (c > bestC) { bestC = c; best = d; }
        }
      }
      for (let i = 0; i < N; i++) { out[outPos + i] += x[best + i] * win[i]; norm[outPos + i] += win[i]; }
      natural = best + Hs;
    }
    const y = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) y[i] = norm[i] > 1e-3 ? out[i] / norm[i] : 0;
    return y;
  }

  function resample(x, factor) { // factor > 1 = shorter (higher pitch when played at the same rate)
    const n = Math.floor(x.length / factor);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = i * factor, j = Math.floor(p), f = p - j;
      y[i] = (x[j] || 0) * (1 - f) + (x[j + 1] || 0) * f;
    }
    return y;
  }

  // speed: tempo factor, semitones: pitch shift. Duration becomes len/speed.
  function adjust(x, speed = 1, semitones = 0, sr = 24000) {
    const p = Math.pow(2, semitones / 12);
    if (Math.abs(p - 1) < 1e-3) return timeStretch(x, speed, sr);
    return resample(timeStretch(x, speed / p, sr), p);
  }

  const api = { timeStretch, resample, adjust };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AvaDSP = api;
})(typeof self !== "undefined" ? self : this);
