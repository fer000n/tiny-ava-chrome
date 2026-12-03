// tiny-ava YouTube bridge. Runs in the page's MAIN world (needs the player API and the page's XHR/fetch).
//
// Why intercept instead of fetching captions ourselves: YouTube's timedtext endpoint requires a
// proof-of-origin token (pot) that only the player can mint; direct requests get empty bodies / 429.
// So we ask the *player* to switch to "auto-translate -> Persian" and read the response of the
// player's own, already-authorised request.
(() => {
  "use strict";
  if (window.__tinyAvaYT) return;
  window.__tinyAvaYT = true;

  const SRC = "tiny-ava-yt";
  const post = (msg) => window.postMessage({ ...msg, source: SRC, dir: "toExt" }, location.origin);

  // Only real caption files: YouTube answers throttled requests (e.g. auto-translate, HTTP 429)
  // with an HTML "Sorry" page, which must never be taken for captions.
  function onCaptionBody(url, body, status) {
    if (status !== 200 || !body || body.length < 20) return;
    const head = body.trimStart().slice(0, 20);
    if (!(head.startsWith("{") || head.startsWith("<?xml") || head.startsWith("<timedtext") || head.startsWith("<transcript"))) return;
    let u;
    try { u = new URL(url, location.href); } catch (_) { return; }
    post({
      type: "captions", body,
      lang: u.searchParams.get("lang") || "", tlang: u.searchParams.get("tlang") || "",
      kind: u.searchParams.get("kind") || "", fmt: u.searchParams.get("fmt") || "", videoId: u.searchParams.get("v") || "",
    });
  }

  // ---- intercept the player's own caption requests (XHR and fetch)
  const isTimedText = (url) => typeof url === "string" && url.includes("/api/timedtext");
  const XO = XMLHttpRequest.prototype.open;
  const XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__avaUrl = String(url);
    return XO.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (isTimedText(this.__avaUrl)) {
      this.addEventListener("load", () => {
        try {
          const t = this.responseType === "" || this.responseType === "text" ? this.responseText
            : this.responseType === "json" ? JSON.stringify(this.response) : null;
          if (t) onCaptionBody(this.__avaUrl, t, this.status);
        } catch (_) {}
      });
    }
    return XS.apply(this, args);
  };
  const F = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input && input.url;
    const p = F.apply(this, arguments);
    if (isTimedText(url)) p.then((r) => r.clone().text().then((t) => onCaptionBody(url, t, r.status))).catch(() => {});
    return p;
  };

  // ---- player control
  const player = () => document.getElementById("movie_player");

  function trackInfo() {
    const p = player();
    const pr = p && p.getPlayerResponse ? p.getPlayerResponse() : window.ytInitialPlayerResponse;
    const r = pr && pr.captions && pr.captions.playerCaptionsTracklistRenderer;
    const videoId = pr && pr.videoDetails && pr.videoDetails.videoId;
    if (!r || !r.captionTracks || !r.captionTracks.length) return { videoId, tracks: [], canTranslateToFa: false };
    return {
      videoId,
      tracks: r.captionTracks.map((t) => ({ languageCode: t.languageCode, kind: t.kind || "", name: (t.name && (t.name.simpleText || (t.name.runs || []).map((x) => x.text).join(""))) || t.languageCode, translatable: !!t.isTranslatable })),
      canTranslateToFa: (r.translationLanguages || []).some((l) => l.languageCode === "fa"),
    };
  }

  // Pick the best source: a real Persian track > a manual track > auto-generated. The source track is
  // loaded *untranslated*: YouTube's own auto-translate (tlang) is heavily rate-limited (HTTP 429 even for
  // the player), so the extension builds full sentences and translates them itself.
  function enablePersian(force) {
    const p = player();
    if (!p || !p.setOption) return { ok: false, reason: "no-player" };
    const info = trackInfo();
    if (!info.tracks.length) return { ok: false, reason: "no-captions", info };
    try { p.loadModule && p.loadModule("captions"); } catch (_) {}
    const fa = info.tracks.find((t) => t.languageCode === "fa" || t.languageCode.startsWith("fa-"));
    if (fa) {
      p.setOption("captions", "track", { languageCode: fa.languageCode, kind: fa.kind });
      return { ok: true, mode: "native", track: fa, info };
    }
    const src = info.tracks.find((t) => !t.kind) || info.tracks.find((t) => t.kind === "asr") || info.tracks[0];
    if (force) {
      // the player does not refetch a track it already has: reload the captions module to force it
      try { p.unloadModule("captions"); p.loadModule("captions"); } catch (_) {}
    }
    p.setOption("captions", "track", { languageCode: src.languageCode, kind: src.kind });
    return { ok: true, mode: "source", track: src, info };
  }

  function setCaptionsVisible(visible) {
    const p = player();
    if (!p) return;
    try { if (visible) p.loadModule("captions"); else p.unloadModule("captions"); } catch (_) {}
  }

  window.addEventListener("message", (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.source !== SRC || m.dir !== "toPage") return;
    if (m.type === "enable") post({ type: "enable-result", reqId: m.reqId, ...enablePersian(!!m.force) });
    else if (m.type === "info") post({ type: "info-result", reqId: m.reqId, info: trackInfo() });
    else if (m.type === "captions-visible") setCaptionsVisible(!!m.visible);
  });

  post({ type: "bridge-ready" });
})();
