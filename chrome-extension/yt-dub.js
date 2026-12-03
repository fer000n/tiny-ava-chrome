// tiny-ava YouTube Persian dubbing controller (isolated-world content script on youtube.com).
//
// Flow: [dub button] -> bridge (yt-main.js, MAIN world) makes the player load the video's caption
// track (Persian if it has one, else the original language, manual or auto-generated) and hands us
// the player's own response -> words are joined into *full sentences* -> sentences shortly ahead of
// the playhead are translated to Persian in batches (background.js) -> synthesized by the offscreen
// engine -> each one is played when the video reaches its start, time-compressed if the Persian speech
// is longer than its slot. The original audio is ducked while a segment speaks, and the Persian text
// is shown as a subtitle instead of YouTube's captions.
//
// YouTube's own auto-translate (tlang=fa) is not used: it is heavily rate-limited (HTTP 429) and it
// translates caption fragments, not sentences.
(() => {
  "use strict";
  document.dispatchEvent(new CustomEvent("tiny-ava-yt-takeover"));
  const life = new AbortController();
  const on = (t, type, fn, opts = {}) => t.addEventListener(type, fn, { ...opts, signal: life.signal });

  const SRC = "tiny-ava-yt";
  const LOOKAHEAD_MS = 15000;      // synthesize segments starting within this window
  const TRANSLATE_AHEAD_MS = 90000; // translate sentences starting within this window
  const TR_MAX_ITEMS = 25, TR_MAX_CHARS = 3500;
  const MAX_INFLIGHT = 3;          // segments being synthesized at once (engine is serial anyway)
  const LATE_DROP_MS = 4000;       // a segment we are this late for is dropped, not spoken
  const MAX_RATE = 1.7;            // max time compression of Persian speech
  const TICK_MS = 100;

  const S = {
    enabled: false,
    videoId: null,
    segs: [],
    gen: 0,              // bumps on seek/new video: keys of older generations are ignored
    loadSeq: 0,          // bumps on every load(): a stale load gives up
    playingKey: null,
    duckTimer: null,
    origVolume: null,
    weSetVolume: false,
    inAd: false,
    source: null,
    sl: "auto",
    translating: false,
    trRetryAt: 0,
    trFails: 0,
    settings: { dubDuck: 0.2 },
  };
  // every caption file the player fetched (filled even while dubbing is off), by video|lang|kind|tlang
  const captionCache = new Map();
  const capKey = (videoId, lang, kind, tlang) => `${videoId}|${lang}|${kind || ""}|${tlang || ""}`;

  chrome.storage.sync.get({ dubDuck: 0.2 }).then((s) => Object.assign(S.settings, s)).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === "sync" && ch.dubDuck) { S.settings.dubDuck = ch.dubDuck.newValue; if (S.playingKey) duck(true); }
  });

  const alive = () => { try { return !!chrome.runtime.id; } catch (_) { return false; } };
  const send = (msg) => { if (alive()) chrome.runtime.sendMessage({ target: "bg", ...msg }).catch(() => {}); };
  const player = () => document.getElementById("movie_player");
  const video = () => document.querySelector("#movie_player video.html5-main-video") || document.querySelector("#movie_player video");
  const keyOf = (seg) => `${S.gen}:${seg.id}`;

  // ------------------------------------------------------------------ bridge (MAIN world)
  let reqSeq = 0;
  const waiters = new Map();
  function toPage(type, data = {}) {
    const reqId = ++reqSeq;
    window.postMessage({ ...data, type, reqId, source: SRC, dir: "toPage" }, location.origin);
    return new Promise((resolve) => {
      waiters.set(reqId, resolve);
      setTimeout(() => { if (waiters.delete(reqId)) resolve(null); }, 3000);
    });
  }
  const captionWaiters = new Set();
  on(window, "message", (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.source !== SRC || m.dir !== "toExt") return;
    if (m.reqId && waiters.has(m.reqId)) { waiters.get(m.reqId)(m); waiters.delete(m.reqId); return; }
    if (m.type === "captions" && m.videoId) {
      captionCache.set(capKey(m.videoId, m.lang, m.kind, m.tlang), m.body);
      for (const w of captionWaiters) if (w.key === capKey(m.videoId, m.lang, m.kind, m.tlang)) { captionWaiters.delete(w); w.resolve(m.body); }
    }
  });

  function waitCaptions(key, ms) {
    if (captionCache.has(key)) return Promise.resolve(captionCache.get(key));
    return new Promise((resolve) => {
      const w = { key, resolve };
      captionWaiters.add(w);
      setTimeout(() => { if (captionWaiters.delete(w)) resolve(null); }, ms);
    });
  }

  // ------------------------------------------------------------------ UI (button, toast, Persian subtitle)
  // 24px icon like the player's own buttons: speaker + "فا"
  const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M2.5 9.2v5.6h3.6l4.4 3.7V5.5L6.1 9.2H2.5z" fill="#fff"/><text x="17.6" y="16.2" text-anchor="middle" font-size="10" font-weight="700" fill="#fff" font-family="AvaVazirmatn,Vazirmatn,Tahoma,sans-serif">فا</text></svg>`;
  const CSS = `
    .tiny-ava-dub-btn{display:inline-flex!important;align-items:center;justify-content:center;position:relative;padding:0!important;vertical-align:top;opacity:.9;
      background:none!important;border:0!important;min-width:40px;height:100%;min-height:40px;cursor:pointer;overflow:visible}
    .tiny-ava-dub-btn:hover{opacity:1}
    .tiny-ava-dub-btn svg{width:24px!important;height:24px!important;flex:none;pointer-events:none}
    .tiny-ava-dub-btn .tiny-ava-bar{position:absolute;left:50%;top:calc(50% + 14px);height:3px;width:0;border-radius:2px;background:#f00;transform:translateX(-50%);transition:width .15s}
    .tiny-ava-dub-btn[aria-pressed="true"] .tiny-ava-bar{width:22px}
    #movie_player.tiny-ava-dubbing .ytp-caption-window-container{display:none!important}`;
  let sheet = null, styleEl = null;
  function ensureStyle() {
    if (sheet || styleEl) return;
    try { // constructed sheet: not subject to the page's style-src CSP
      sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    } catch (_) {
      sheet = null;
      styleEl = document.createElement("style");
      styleEl.textContent = CSS;
      document.documentElement.appendChild(styleEl);
    }
  }
  function removeStyle() {
    if (sheet) { try { document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet); } catch (_) {} sheet = null; }
    if (styleEl) { styleEl.remove(); styleEl = null; }
  }

  let btn = null;
  let toastHost = null, toastEl = null, toastTimer = null;
  let subHost = null, subEl = null, subText = "";

  function ensureFont() {
    if ([...document.fonts].some((f) => f.family === "AvaVazirmatn")) return;
    fetch(chrome.runtime.getURL("fonts/Vazirmatn.woff2")).then((r) => r.arrayBuffer())
      .then((b) => new FontFace("AvaVazirmatn", b, { weight: "100 900" }).load()).then((f) => document.fonts.add(f)).catch(() => {});
  }

  function mountButton() {
    const bar = document.querySelector("#movie_player .ytp-right-controls");
    if (!bar) return;
    if (btn && btn.isConnected) return;
    ensureStyle();
    ensureFont();
    btn = document.createElement("button");
    btn.className = "ytp-button tiny-ava-dub-btn";
    btn.setAttribute("aria-label", "دوبله فارسی (آوا)");
    btn.setAttribute("data-tooltip-title", "دوبله فارسی (آوا)");
    btn.title = "دوبله فارسی (آوا)";
    btn.innerHTML = ICON + '<span class="tiny-ava-bar"></span>';
    btn.addEventListener("click", (e) => { e.stopPropagation(); setEnabled(!S.enabled); });
    bar.prepend(btn);
    paintButton();
  }

  function paintButton() {
    if (btn) btn.setAttribute("aria-pressed", String(S.enabled));
    const p = player();
    if (p) p.classList.toggle("tiny-ava-dubbing", S.enabled); // hides YouTube's own captions
  }

  function toast(text, ms = 3500) {
    const p = player();
    if (!p) return;
    ensureFont();
    if (!toastHost || !toastHost.isConnected) {
      toastHost = document.createElement("tiny-ava-yt-toast");
      toastHost.style.cssText = "position:absolute;top:14px;left:50%;transform:translateX(-50%);z-index:80;pointer-events:none;";
      const root = toastHost.attachShadow({ mode: "closed" });
      root.innerHTML = `<style>
        div{font:500 14px/1.6 "AvaVazirmatn",Vazirmatn,Tahoma,sans-serif;direction:rtl;color:#f3f4f6;background:rgba(17,24,39,.88);
            padding:6px 14px;border-radius:999px;box-shadow:0 4px 16px rgba(0,0,0,.35);opacity:0;transition:opacity .25s;white-space:nowrap}
        div.show{opacity:1} b{color:#5eead4;font-weight:700}</style><div></div>`;
      toastEl = root.querySelector("div");
      p.appendChild(toastHost);
    }
    toastEl.innerHTML = text;
    console.debug("[tiny-ava dub]", text.replace(/<[^>]+>/g, ""));
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(() => toastEl.classList.remove("show"), ms);
  }

  function showSubtitle(text) {
    text = text || "";
    if (text === subText && (!text || (subHost && subHost.isConnected))) return;
    subText = text;
    const p = player();
    if (!p) return;
    if (!subHost || !subHost.isConnected) {
      subHost = document.createElement("tiny-ava-yt-sub");
      subHost.style.cssText = "position:absolute;left:0;right:0;bottom:64px;z-index:40;display:flex;justify-content:center;pointer-events:none;";
      const root = subHost.attachShadow({ mode: "closed" });
      root.innerHTML = `<style>
        div{font:600 clamp(15px,2.3vw,30px)/1.7 "AvaVazirmatn",Vazirmatn,Tahoma,sans-serif;direction:rtl;unicode-bidi:plaintext;text-align:center;
            color:#fff;background:rgba(8,8,8,.72);padding:2px 12px;border-radius:6px;max-width:82%;
            display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
        div:empty{display:none}</style><div></div>`;
      subEl = root.querySelector("div");
      p.appendChild(subHost);
    }
    subEl.textContent = text;
  }

  // ------------------------------------------------------------------ ducking
  function duck(onOff) {
    const v = video();
    if (!v) return;
    clearTimeout(S.duckTimer);
    if (onOff) {
      if (S.origVolume == null) S.origVolume = v.volume;
      S.weSetVolume = true;
      v.volume = Math.max(0, Math.min(1, S.origVolume * S.settings.dubDuck));
    } else {
      // small grace period so back-to-back segments don't make the music "pump"
      S.duckTimer = setTimeout(() => {
        if (S.playingKey || S.origVolume == null) return;
        S.weSetVolume = true;
        v.volume = S.origVolume;
        S.origVolume = null;
      }, 350);
    }
  }
  on(document, "volumechange", (e) => {
    if (!(e.target instanceof HTMLVideoElement)) return;
    if (S.weSetVolume) { S.weSetVolume = false; return; }
    if (S.origVolume != null) S.origVolume = e.target.volume / Math.max(0.01, S.settings.dubDuck); // user changed volume while ducked
  }, { capture: true });

  // ------------------------------------------------------------------ translation (batched, ahead of the playhead)
  function translateAhead(tMs) {
    if (S.translating || Date.now() < S.trRetryAt || !S.segs.length) return null;
    const segs = S.segs;
    const batch = [];
    let chars = 0;
    for (const s of segs) {
      if (s.end <= tMs || s.text != null) { if (batch.length) break; else continue; } // a contiguous run only
      if (s.start > tMs + TRANSLATE_AHEAD_MS || batch.length >= TR_MAX_ITEMS || chars + s.src.length > TR_MAX_CHARS) break;
      batch.push(s);
      chars += s.src.length;
    }
    if (!batch.length) return null;
    S.translating = true;
    return chrome.runtime.sendMessage({ target: "bg", cmd: "translate", sl: S.sl, texts: batch.map((s) => s.src) })
      .then((r) => {
        if (!r || !r.ok || !Array.isArray(r.fa)) throw new Error((r && r.message) || "no response");
        if (S.segs !== segs) return;
        batch.forEach((s, i) => {
          s.text = String(r.fa[i] || "").trim();
          if (!s.text) s.state = "failed";
        });
        S.trFails = 0;
      })
      .catch((e) => {
        S.trFails++;
        S.trRetryAt = Date.now() + Math.min(30000, 2000 * 2 ** S.trFails);
        console.warn("tiny-ava: translate failed", e);
        if (S.enabled && S.trFails === 2) toast("ترجمه‌ی زیرنویس با خطا روبه‌رو شد؛ دوباره تلاش می‌کنم…", 4000);
      })
      .finally(() => { S.translating = false; });
  }

  // ------------------------------------------------------------------ dubbing core
  function resetSegments() {
    const pending = S.segs.filter((s) => s.state === "preparing" || s.state === "ready").map(keyOf);
    if (pending.length) send({ cmd: "dub-cancel", keys: pending });
    send({ cmd: "dub-stop-audio" });
    S.gen++;
    S.playingKey = null;
    duck(false);
    const t = (video()?.currentTime || 0) * 1000;
    for (const s of S.segs) if (s.state !== "failed" || s.text) s.state = s.end < t ? "done" : "idle";
  }

  async function load() {
    const p = player();
    if (!p) return;
    const seq = ++S.loadSeq;
    const stale = () => !S.enabled || seq !== S.loadSeq;
    toast("در حال آماده‌سازی دوبله فارسی…", 0);
    const res = await toPage("enable");
    if (stale()) return;
    if (!res || !res.ok) {
      const reason = res && res.reason;
      toast(reason === "no-captions" ? "این ویدیو زیرنویس (حتی خودکار) ندارد؛ دوبله ممکن نیست."
        : "پلیر یوتیوب هنوز آماده نیست؛ دوباره امتحان کنید.", 6000);
      setEnabled(false, true);
      return;
    }
    const native = res.mode === "native";
    S.videoId = res.info.videoId;
    S.sl = native ? "fa" : "auto";
    S.source = native ? "زیرنویس فارسی" : `ترجمه از ${res.track.name}`;
    const key = capKey(S.videoId, res.track.languageCode, res.track.kind, "");
    let body = await waitCaptions(key, 6000);
    if (stale()) return;
    if (!body) { // the player may have had the track before we were listening: make it fetch again
      await toPage("enable", { force: true });
      body = await waitCaptions(key, 9000);
      if (stale()) return;
    }
    if (!body) {
      toast("زیرنویس ویدیو دریافت نشد. صفحه را رفرش کنید و دوباره امتحان کنید.", 7000);
      setEnabled(false, true);
      return;
    }
    let sentences = [];
    try { sentences = AvaCaptions.toSentences(AvaCaptions.parseWords(body)); } catch (e) { console.warn("tiny-ava: caption parse failed", e); }
    if (!sentences.length) { toast("زیرنویس این ویدیو متنی برای گفتن ندارد.", 5000); setEnabled(false, true); return; }
    S.segs = sentences.map((s) => ({ ...s, src: s.text, text: native ? s.text : null, state: "idle", durMs: 0 }));
    S.trFails = 0; S.trRetryAt = 0;
    resetSegments();
    if (!native) {
      toast("در حال ترجمه‌ی زیرنویس…", 0);
      await translateAhead((video()?.currentTime || 0) * 1000);
      if (stale()) return;
      if (!S.segs.some((s) => s.text)) {
        toast("ترجمه‌ی زیرنویس انجام نشد (اتصال به Google Translate). کمی بعد دوباره امتحان کنید.", 7000);
        setEnabled(false, true);
        return;
      }
    }
    toast(`دوبله‌ی فارسی فعال شد <b>·</b> ${S.source}`, 4000);
  }

  function tick() {
    if (!S.enabled || !S.segs.length) return;
    const v = video(), p = player();
    if (!v || !p) return;
    const ad = p.classList.contains("ad-showing");
    if (ad !== S.inAd) {
      S.inAd = ad;
      if (ad) { send({ cmd: "dub-stop-audio" }); S.playingKey = null; duck(false); }
      else resetSegments(); // back from the ad: same as a seek
    }
    if (ad) { showSubtitle(""); return; }
    const t = v.currentTime * 1000;
    const rate = v.playbackRate || 1;

    // Persian subtitle: the sentence being spoken, else the one whose time it is
    const cur = S.segs.find((s) => `${S.gen}:${s.id}` === S.playingKey) ||
                S.segs.find((s) => s.text && s.start <= t && t <= s.end + 400);
    showSubtitle(cur ? cur.text : "");

    if (v.paused || v.seeking) return;
    translateAhead(t);

    // 1) synthesize ahead (in order), at most MAX_INFLIGHT at a time; only translated sentences
    let inflight = S.segs.filter((s) => s.state === "preparing").length;
    for (const s of S.segs) {
      if (inflight >= MAX_INFLIGHT || s.start > t + LOOKAHEAD_MS * rate) break;
      if (s.state === "idle" && s.end > t) {
        if (!s.text) break; // keep order: wait for its translation
        s.state = "preparing";
        inflight++;
        send({ cmd: "dub-prepare", key: keyOf(s), text: s.text });
      }
    }

    // 2) play the earliest segment whose time has come, unless one is still speaking
    if (S.playingKey) return;
    const i = S.segs.findIndex((s) => s.state !== "done" && s.state !== "failed" && s.start <= t + 60);
    if (i < 0) return;
    const seg = S.segs[i];
    // drop everything we are hopelessly late for (keep the latest one that is due)
    const next = S.segs[i + 1];
    if (next && next.start <= t + 60 && seg.state !== "ready") { seg.state = "done"; return; }
    if (t - seg.start > LATE_DROP_MS * rate && seg.state !== "ready") { seg.state = "done"; return; }
    if (seg.state !== "ready") return; // still translating/synthesizing: wait (it will be compressed more)
    const slotEnd = next ? next.start : seg.end + 800;
    const slotMs = Math.max(300, (slotEnd - t) / rate);
    const r = AvaCaptions.fitRate(seg.durMs, slotMs * 0.95, MAX_RATE);
    S.playingKey = keyOf(seg);
    seg.state = "playing";
    duck(true);
    send({ cmd: "dub-play", key: keyOf(seg), rate: r });
  }

  // engine events
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type !== "ava-dub" || !S.enabled) return;
    const [g, id] = String(msg.key || "").split(":").map(Number);
    if (g !== S.gen) return;
    const seg = S.segs[id];
    if (!seg) return;
    if (msg.kind === "ready" && seg.state === "preparing") { seg.state = "ready"; seg.durMs = msg.durMs; }
    else if (msg.kind === "failed") { seg.state = "failed"; if (S.playingKey === msg.key) { S.playingKey = null; duck(false); } }
    else if (msg.kind === "ended" && S.playingKey === msg.key) { seg.state = "done"; S.playingKey = null; duck(false); tick(); }
  });

  function stopDubbing() {
    S.loadSeq++;
    S.segs = [];
    S.playingKey = null;
    S.gen++;
    duck(false);
    showSubtitle("");
  }

  function setEnabled(onOff, silent = false) {
    if (S.enabled === onOff) return;
    S.enabled = onOff;
    chrome.storage.local.set({ ytDubEnabled: onOff }).catch(() => {});
    paintButton();
    if (onOff) {
      send({ cmd: "dub-start" });
      load();
    } else {
      send({ cmd: "dub-end" });
      stopDubbing();
      if (!silent) toast("دوبله‌ی فارسی خاموش شد.", 2000);
    }
  }

  // video events
  on(document, "seeking", (e) => { if (S.enabled && e.target === video()) resetSegments(); }, { capture: true });
  on(document, "pause", (e) => { if (S.enabled && e.target === video()) send({ cmd: "dub-pause" }); }, { capture: true });
  on(document, "play", (e) => { if (S.enabled && e.target === video()) send({ cmd: "dub-resume" }); }, { capture: true });

  // SPA navigation: a new video replaces the old one in the same player
  on(document, "yt-navigate-finish", () => {
    mountButton();
    if (!S.enabled) return;
    send({ cmd: "dub-stop-audio" });
    stopDubbing();
    if (/\/watch|\/shorts\//.test(location.pathname)) setTimeout(() => { if (S.enabled) load(); }, 1200);
  });

  const timer = setInterval(() => { if (!alive()) { teardown(); return; } mountButton(); tick(); }, TICK_MS);
  function teardown() {
    clearInterval(timer);
    life.abort();
    if (btn) btn.remove();
    if (toastHost) toastHost.remove();
    if (subHost) subHost.remove();
    const p = player();
    if (p) p.classList.remove("tiny-ava-dubbing");
    removeStyle();
  }
  on(document, "tiny-ava-yt-takeover", teardown);

  // Restore the user's choice: dubbing stays on across videos until turned off.
  chrome.storage.local.get({ ytDubEnabled: false }).then(({ ytDubEnabled }) => {
    if (ytDubEnabled && /\/watch/.test(location.pathname)) setTimeout(() => setEnabled(true, true), 1500);
  }).catch(() => {});
})();
