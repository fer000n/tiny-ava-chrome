// tiny-ava YouTube Persian dubbing controller (isolated-world content script on youtube.com).
//
// Flow: [dub button] -> bridge (yt-main.js, MAIN world) switches the player to Persian captions
// (native or auto-translated) and hands us the caption file -> cues are grouped into segments ->
// segments inside a look-ahead window are synthesized by the offscreen engine -> each one is played
// when the video reaches its start, time-compressed if the Persian speech is longer than its slot.
// The original audio is ducked while a segment speaks.
(() => {
  "use strict";
  document.dispatchEvent(new CustomEvent("tiny-ava-yt-takeover"));
  const life = new AbortController();
  const on = (t, type, fn, opts = {}) => t.addEventListener(type, fn, { ...opts, signal: life.signal });

  const SRC = "tiny-ava-yt";
  const LOOKAHEAD_MS = 15000;   // synthesize segments starting within this window
  const MAX_INFLIGHT = 3;       // segments being synthesized at once (engine is serial anyway)
  const LATE_DROP_MS = 4000;    // a segment we are this late for is dropped, not spoken
  const MAX_RATE = 1.7;         // max time compression of Persian speech
  const TICK_MS = 100;

  const S = {
    enabled: false,
    videoId: null,
    segs: [],
    gen: 0,              // bumps on seek/new video: keys of older generations are ignored
    playingKey: null,
    duckTimer: null,
    origVolume: null,
    weSetVolume: false,
    inAd: false,
    source: null,
    settings: { dubDuck: 0.2 },
  };
  const captionCache = new Map(); // videoId -> caption body in Persian (filled even when dubbing is off)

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
    window.postMessage({ source: SRC, dir: "toPage", type, reqId, ...data }, location.origin);
    return new Promise((resolve) => {
      waiters.set(reqId, resolve);
      setTimeout(() => { if (waiters.delete(reqId)) resolve(null); }, 3000);
    });
  }
  let captionWaiter = null;
  on(window, "message", (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.source !== SRC || m.dir !== "toExt") return;
    if (m.reqId && waiters.has(m.reqId)) { waiters.get(m.reqId)(m); waiters.delete(m.reqId); return; }
    if (m.type === "captions") {
      const isFa = m.tlang === "fa" || (!m.tlang && /^fa/.test(m.lang));
      if (!isFa || !m.videoId) return;
      captionCache.set(m.videoId, m.body);
      if (captionWaiter && captionWaiter.videoId === m.videoId) { captionWaiter.resolve(m.body); captionWaiter = null; }
    }
  });

  function waitCaptions(videoId, ms = 12000) {
    if (captionCache.has(videoId)) return Promise.resolve(captionCache.get(videoId));
    return new Promise((resolve) => {
      captionWaiter = { videoId, resolve };
      setTimeout(() => { if (captionWaiter && captionWaiter.resolve === resolve) { captionWaiter = null; resolve(null); } }, ms);
    });
  }

  // ------------------------------------------------------------------ UI (button + status toast)
  const ICON = `<svg viewBox="0 0 36 36" width="100%" height="100%"><path d="M9 15v6h4l5 4V11l-5 4H9z" fill="#fff"/><path d="M21 14.5a5 5 0 0 1 0 7" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/><text x="26.5" y="27" font-size="8.5" font-weight="700" fill="#fff" font-family="Tahoma,sans-serif">فا</text></svg>`;
  let btn = null;
  let toastHost = null, toastEl = null, toastTimer = null;

  function ensureFont() {
    if ([...document.fonts].some((f) => f.family === "AvaVazirmatn")) return;
    fetch(chrome.runtime.getURL("fonts/Vazirmatn.woff2")).then((r) => r.arrayBuffer())
      .then((b) => new FontFace("AvaVazirmatn", b, { weight: "100 900" }).load()).then((f) => document.fonts.add(f)).catch(() => {});
  }

  function mountButton() {
    const bar = document.querySelector("#movie_player .ytp-right-controls");
    if (!bar) return;
    if (btn && btn.isConnected) return;
    btn = document.createElement("button");
    btn.className = "ytp-button tiny-ava-dub-btn";
    btn.setAttribute("aria-label", "دوبله فارسی (آوا)");
    btn.setAttribute("data-tooltip-title", "دوبله فارسی (آوا)");
    btn.title = "دوبله فارسی (آوا)";
    btn.innerHTML = ICON;
    btn.style.cssText = "position:relative;opacity:.9";
    btn.addEventListener("click", (e) => { e.stopPropagation(); setEnabled(!S.enabled); });
    bar.prepend(btn);
    paintButton();
  }

  function paintButton() {
    if (!btn) return;
    btn.setAttribute("aria-pressed", String(S.enabled));
    btn.style.background = S.enabled ? "radial-gradient(circle, rgba(20,184,166,.55) 0 55%, transparent 60%)" : "";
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

  // ------------------------------------------------------------------ dubbing core
  function resetSegments() {
    const pending = S.segs.filter((s) => s.state === "preparing" || s.state === "ready").map(keyOf);
    if (pending.length) send({ cmd: "dub-cancel", keys: pending });
    send({ cmd: "dub-stop-audio" });
    S.gen++;
    S.playingKey = null;
    duck(false);
    const t = (video()?.currentTime || 0) * 1000;
    for (const s of S.segs) s.state = s.end < t ? "done" : "idle";
  }

  async function load() {
    const p = player();
    if (!p) return;
    toast("در حال آماده‌سازی دوبله فارسی…", 0);
    const res = await toPage("enable");
    if (!S.enabled) return;
    if (!res || !res.ok) {
      const reason = res && res.reason;
      toast(reason === "no-captions" ? "این ویدیو زیرنویس (حتی خودکار) ندارد؛ دوبله ممکن نیست."
        : reason === "no-fa-translation" ? "ترجمه‌ی خودکار به فارسی برای این ویدیو در دسترس نیست."
        : "پلیر یوتیوب هنوز آماده نیست؛ دوباره امتحان کنید.", 6000);
      setEnabled(false, true);
      return;
    }
    S.videoId = res.info.videoId;
    S.source = res.mode === "native" ? "زیرنویس فارسی" : `ترجمه‌ی خودکار از ${res.track.name}`;
    const body = await waitCaptions(S.videoId);
    if (!S.enabled || (res.info.videoId !== S.videoId)) return;
    if (!body) {
      toast("زیرنویس فارسی دریافت نشد. یک بار زیرنویس (CC) را روشن/خاموش کنید و دوباره امتحان کنید.", 7000);
      setEnabled(false, true);
      return;
    }
    let cues = [];
    try { cues = AvaCaptions.parse(body); } catch (e) { console.warn("tiny-ava: caption parse failed", e); }
    S.segs = AvaCaptions.segment(cues).map((s) => ({ ...s, state: "idle", durMs: 0 }));
    if (!S.segs.length) { toast("زیرنویس خالی بود.", 5000); setEnabled(false, true); return; }
    resetSegments();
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
    if (ad || v.paused || v.seeking) return;
    const t = v.currentTime * 1000;
    const rate = v.playbackRate || 1;

    // 1) synthesize ahead (in order), at most MAX_INFLIGHT at a time
    let inflight = S.segs.filter((s) => s.state === "preparing").length;
    for (const s of S.segs) {
      if (inflight >= MAX_INFLIGHT || s.start > t + LOOKAHEAD_MS * rate) break;
      if (s.state === "idle" && s.end > t) {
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
    if (seg.state !== "ready") return; // still synthesizing: wait (it will be compressed more)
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
      S.segs = [];
      S.playingKey = null;
      S.gen++;
      duck(false);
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
    S.segs = [];
    S.playingKey = null;
    S.gen++;
    duck(false);
    if (/\/watch|\/shorts\//.test(location.pathname)) setTimeout(() => { if (S.enabled) load(); }, 1200);
  });

  const timer = setInterval(() => { if (!alive()) { teardown(); return; } mountButton(); tick(); }, TICK_MS);
  function teardown() {
    clearInterval(timer);
    life.abort();
    if (btn) btn.remove();
    if (toastHost) toastHost.remove();
  }
  on(document, "tiny-ava-yt-takeover", teardown);

  // Restore the user's choice: dubbing stays on across videos until turned off.
  chrome.storage.local.get({ ytDubEnabled: false }).then(({ ytDubEnabled }) => {
    if (ytDubEnabled && /\/watch/.test(location.pathname)) setTimeout(() => setEnabled(true, true), 1500);
  }).catch(() => {});
})();
