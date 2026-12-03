// tiny-ava content script: floating "read aloud" button on text selection + mini player.
// All UI lives in a closed shadow root so page CSS can't break it (and vice versa).
(() => {
  "use strict";
  // Re-injection (after the extension is installed/reloaded) must replace an older, orphaned copy:
  // DOM events cross isolated worlds, so tell the old instance to tear itself down.
  document.dispatchEvent(new CustomEvent("tiny-ava-takeover"));
  document.querySelectorAll("tiny-ava-ui").forEach((el) => el.remove());
  const life = new AbortController();
  const on = (target, type, fn, opts = {}) => target.addEventListener(type, fn, { ...opts, signal: life.signal });
  on(document, "tiny-ava-takeover", () => teardown());
  function teardown() {
    life.abort();
    host.remove();
  }
  const alive = () => { try { return !!chrome.runtime.id; } catch (_) { return false; } };
  function send(msg) {
    if (!alive()) { showOrphaned(); return; }
    try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch (_) { showOrphaned(); }
  }

  let settings = { showButton: true, persianOnly: true };
  chrome.storage.sync.get(settings).then((s) => { settings = { ...settings, ...s }; }).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "sync") return;
    for (const k of Object.keys(ch)) settings[k] = ch[k].newValue;
    if (!settings.showButton) hideButton();
  });

  // ------------------------------------------------------------------ DOM
  const host = document.createElement("tiny-ava-ui");
  host.style.cssText = "all:initial;position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647;";
  const root = host.attachShadow({ mode: "closed" });

  const ICON_SPEAKER = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16 8.5a4.5 4.5 0 0 1 0 7M18.5 6a8 8 0 0 1 0 12" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>`;
  const ICON = {
    pause: `<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>`,
    play: `<svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z" fill="currentColor"/></svg>`,
    stop: `<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>`,
    // In RTL "next" points left.
    next: `<svg viewBox="0 0 24 24"><path d="M17 6L9 12l8 6zM7 6h2v12H7z" fill="currentColor"/></svg>`,
    prev: `<svg viewBox="0 0 24 24"><path d="M7 6l8 6-8 6zM15 6h2v12h-2z" fill="currentColor"/></svg>`,
  };

  root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; font-family: "AvaVazirmatn", "Vazirmatn", Tahoma, sans-serif; }
  .btn {
    position: absolute; width: 36px; height: 36px; border-radius: 50%; border: 0; padding: 7px;
    color: #fff; background: linear-gradient(135deg, #14b8a6, #0f766e); cursor: pointer;
    box-shadow: 0 4px 14px rgba(15,118,110,.35), 0 1px 3px rgba(0,0,0,.2);
    opacity: 0; transform: scale(.7) translateY(4px); pointer-events: none;
    transition: opacity .22s ease, transform .22s cubic-bezier(.2,.9,.3,1.3);
  }
  .btn.show { opacity: 1; transform: none; pointer-events: auto; }
  .btn:hover { filter: brightness(1.08); }
  .btn:focus-visible { outline: 3px solid #fbbf24; outline-offset: 2px; }
  .btn svg { width: 100%; height: 100%; display: block; }

  .player {
    position: fixed; bottom: 18px; left: 50%; direction: rtl;
    transform: translate(-50%, 16px); opacity: 0; pointer-events: none;
    transition: opacity .25s ease, transform .25s ease;
    display: flex; align-items: center; gap: 6px; padding: 6px 8px 6px 6px;
    min-width: 280px; max-width: min(560px, calc(100vw - 24px));
    background: rgba(17, 24, 39, .94); color: #f3f4f6; border-radius: 22px;
    box-shadow: 0 10px 30px rgba(0,0,0,.3); backdrop-filter: blur(8px); overflow: hidden;
  }
  .player.show { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }
  .player button {
    flex: none; width: 34px; height: 34px; border-radius: 50%; border: 0; padding: 8px;
    background: transparent; color: inherit; cursor: pointer;
  }
  .player button:hover { background: rgba(255,255,255,.12); }
  .player button.main { background: #14b8a6; color: #04201d; }
  .player button.main:hover { background: #2dd4bf; }
  .player button:focus-visible { outline: 2px solid #fbbf24; }
  .player svg { width: 100%; height: 100%; display: block; }
  .info { flex: 1; min-width: 0; padding: 0 6px; line-height: 1.35; }
  .count { font-size: 11px; color: #5eead4; }
  .text { font-size: 13px; line-height: 1.5; overflow: hidden; display: -webkit-box;
          -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
  .bar { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: rgba(255,255,255,.08); }
  .bar > i { display: block; height: 100%; width: 0; background: #14b8a6; transition: width .3s ease; margin-right: 0; margin-left: auto; }
  .spin { width: 16px; height: 16px; border-radius: 50%; border: 2px solid rgba(94,234,212,.3); border-top-color: #5eead4;
          animation: r .8s linear infinite; flex: none; display: none; }
  .loading .spin { display: block; }
  @keyframes r { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .btn, .player { transition: none; } .spin { animation: none; } }
</style>
<button class="btn" title="خواندن متن انتخاب‌شده با آوا" aria-label="خواندن متن انتخاب‌شده">${ICON_SPEAKER}</button>
<div class="player" role="region" aria-label="پخش‌کننده آوا">
  <button class="main" data-act="toggle" title="مکث / ادامه" aria-label="مکث">${ICON.pause}</button>
  <button data-act="prev" title="جمله قبل" aria-label="جمله قبل">${ICON.prev}</button>
  <button data-act="next" title="جمله بعد" aria-label="جمله بعد">${ICON.next}</button>
  <div class="spin"></div>
  <div class="info"><div class="count">آماده‌سازی…</div><div class="text" dir="rtl"></div></div>
  <button data-act="stop" title="توقف" aria-label="توقف">${ICON.stop}</button>
  <div class="bar"><i></i></div>
</div>`;

  const btn = root.querySelector(".btn");
  const player = root.querySelector(".player");
  const mainBtn = player.querySelector(".main");
  const countEl = player.querySelector(".count");
  const textEl = player.querySelector(".text");
  const barEl = player.querySelector(".bar > i");

  // Vazirmatn for the widget. @font-face is ignored inside a shadow root, so register it on the document
  // with the FontFace API. Loaded from bytes (no URL), so the page's CSP font-src cannot block it, and a
  // private family name so the page's own fonts are never affected.
  let fontState = 0; // 0 = not loaded, 1 = loading/loaded
  function ensureFont() {
    if (fontState) return;
    fontState = 1;
    fetch(chrome.runtime.getURL("fonts/Vazirmatn.woff2"))
      .then((r) => r.arrayBuffer())
      .then((buf) => new FontFace("AvaVazirmatn", buf, { weight: "100 900" }).load())
      .then((ff) => document.fonts.add(ff))
      .catch(() => { fontState = 0; });
  }

  // Re-append when showing so we sit above other extensions' overlays (same max z-index: later in DOM wins).
  function mount(toTop = false) {
    ensureFont();
    const parent = document.body || document.documentElement;
    if (!host.isConnected || (toTop && parent.lastElementChild !== host)) parent.appendChild(host);
  }

  // ------------------------------------------------------------------ selection
  let pendingText = "";
  let showTimer = null;

  function currentSelection() {
    const el = document.activeElement;
    if (el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && /^(text|search|url)?$/i.test(el.type)))) {
      try {
        const { selectionStart: a, selectionEnd: b } = el;
        if (a != null && b != null && b > a) return { text: el.value.slice(a, b), rect: el.getBoundingClientRect(), inField: true };
      } catch (_) {}
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const text = sel.toString();
    const range = sel.getRangeAt(sel.rangeCount - 1);
    const rects = range.getClientRects();
    const rect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    return { text, rect };
  }

  function eligible(text) {
    const t = (text || "").trim();
    if (t.length < 2) return false;
    if (settings.persianOnly && !/[؀-ۿ]/.test(t)) return false;
    return /[\p{L}\p{N}]/u.test(t);
  }

  function showButtonAt(x, y) {
    if (!alive()) { teardown(); return; }
    mount(true);
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    const cx = Math.max(6, Math.min(vw - 42, x));
    const cy = Math.max(6, Math.min(vh - 42, y));
    btn.style.left = cx + window.scrollX + "px";
    btn.style.top = cy + window.scrollY + "px";
    btn.classList.remove("show");
    void btn.offsetWidth; // restart the fade
    btn.classList.add("show");
  }

  function hideButton() { btn.classList.remove("show"); pendingText = ""; }

  function onSelectionDone(ev) {
    if (!settings.showButton) return;
    if (ev && ev.composedPath && ev.composedPath().includes(host)) return;
    clearTimeout(showTimer);
    showTimer = setTimeout(() => {
      const s = currentSelection();
      if (!s || !eligible(s.text)) { hideButton(); return; }
      pendingText = s.text;
      let x, y;
      if (s.inField || !s.rect || (!s.rect.width && !s.rect.height)) {
        x = (ev && ev.clientX != null ? ev.clientX : 20) + 10;
        y = (ev && ev.clientY != null ? ev.clientY : 20) - 46;
      } else {
        // Beside the end of the last selected line, vertically centred on it. Other extensions
        // (translators, dictionaries) usually pop their bubble *below* the selection, so stay out of that spot.
        const sel = window.getSelection();
        const node = sel && sel.focusNode ? (sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement) : document.body;
        const rtl = getComputedStyle(node || document.body).direction === "rtl";
        x = rtl ? s.rect.left - 44 : s.rect.right + 8;
        y = s.rect.top + s.rect.height / 2 - 18;
      }
      showButtonAt(x, y);
    }, 120);
  }

  on(document, "mouseup", onSelectionDone, { capture: true });
  on(document, "keyup", (e) => {
    if (e.key === "Escape") { hideButton(); return; }
    if (e.shiftKey || e.key === "Shift" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a")) onSelectionDone(e);
  }, { capture: true });
  on(document, "mousedown", (e) => {
    if (e.composedPath().includes(host)) return;
    hideButton();
  }, { capture: true });
  on(document, "selectionchange", () => {
    const sel = window.getSelection();
    if (pendingText && sel && sel.isCollapsed && !document.activeElement?.matches?.("textarea,input")) hideButton();
  });

  // Keep the page selection intact when the button is pressed.
  btn.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
  btn.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    const text = pendingText;
    hideButton();
    if (text) {
      showPlayer({ state: "loading", index: 0, total: 0, sentence: "" });
      send({ target: "bg", cmd: "speak", text });
    }
  });

  // ------------------------------------------------------------------ player
  let hideTimer = null;
  let paused = false;
  const fa = (n) => String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);

  function showPlayer(st) {
    mount();
    clearTimeout(hideTimer);
    player.classList.add("show");
    player.classList.toggle("loading", st.state === "loading");
    paused = st.state === "paused" || !!st.paused;
    mainBtn.innerHTML = paused ? ICON.play : ICON.pause;
    mainBtn.setAttribute("aria-label", paused ? "ادامه" : "مکث");
    if (st.total) {
      countEl.textContent = st.state === "loading" ? `ساخت جمله ${fa(st.index + 1)} از ${fa(st.total)}…` : `جمله ${fa(st.index + 1)} از ${fa(st.total)}`;
      barEl.style.width = ((st.index + (st.state === "loading" ? 0 : 0.5)) / st.total) * 100 + "%";
    } else {
      countEl.textContent = "آماده‌سازی موتور صدا…";
      barEl.style.width = "0";
    }
    if (st.sentence) {
      textEl.textContent = st.sentence;
      // Direction from the language, not from the first character (a leading Latin word flipped it to LTR).
      textEl.dir = /[؀-ۿ]/.test(st.sentence) ? "rtl" : "auto";
      textEl.title = st.sentence;
    }
    else if (!st.total) textEl.textContent = "";
  }

  function showOrphaned() {
    showPlayer({ state: "error" });
    countEl.textContent = "افزونه به‌روز شده";
    textEl.textContent = "لطفاً صفحه را یک بار رفرش کنید (F5).";
    player.classList.remove("loading");
    hidePlayer(5000);
  }

  function hidePlayer(delay = 0) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => player.classList.remove("show"), delay);
  }

  player.addEventListener("mousedown", (e) => e.stopPropagation());
  player.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    if (act === "stop") { send({ target: "bg", cmd: "stop" }); hidePlayer(); }
    else if (act === "toggle") send({ target: "bg", cmd: paused ? "resume" : "pause" });
    else if (act === "next") send({ target: "bg", cmd: "skip", delta: 1 });
    else if (act === "prev") send({ target: "bg", cmd: "skip", delta: -1 });
  });

  // ------------------------------------------------------------------ main article text
  function articleText() {
    const cands = [...document.querySelectorAll("article, main, [role=main], .post-content, .entry-content, #content")];
    let best = null, bestLen = 0;
    for (const c of cands.length ? cands : [document.body]) {
      const len = (c.innerText || "").length;
      if (len > bestLen) { best = c; bestLen = len; }
    }
    if (!best) return "";
    const blocks = best.querySelectorAll("h1,h2,h3,h4,p,li,blockquote");
    const parts = [];
    for (const b of blocks) {
      if (b.closest("nav,aside,footer,header:not(article header),form,[aria-hidden=true]")) continue;
      if (b.tagName === "LI" && b.querySelector("p")) continue;
      const t = (b.innerText || "").trim();
      if (t.length > 1) parts.push(t);
    }
    return parts.length ? parts.join("\n\n") : best.innerText;
  }

  // ------------------------------------------------------------------ messages
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "ava-get-selection") {
      const s = currentSelection();
      sendResponse({ text: s ? s.text : "" });
      return;
    }
    if (msg.type === "ava-get-article") { sendResponse({ text: articleText() }); return; }
    if (msg.type !== "ava-state") return;
    if (msg.state === "loading" || msg.state === "playing" || msg.state === "paused") showPlayer(msg);
    else if (msg.state === "done") { barEl.style.width = "100%"; countEl.textContent = "پایان ✓"; player.classList.remove("loading"); hidePlayer(1400); }
    else if (msg.state === "error") {
      showPlayer({ state: "error" });
      countEl.textContent = "خطا";
      textEl.textContent = msg.message || "مشکلی پیش آمد.";
      player.classList.remove("loading");
      hidePlayer(4000);
    } else hidePlayer();
  });
})();
