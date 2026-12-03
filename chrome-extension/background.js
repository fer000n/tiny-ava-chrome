// tiny-ava service worker: message relay, offscreen engine lifecycle, context menu, shortcuts.
"use strict";
importScripts("voices.js");

const OFFSCREEN_URL = "offscreen.html";
const DEFAULTS = {
  voice: AvaVoices.DEFAULT_VOICE, speed: 1.0, pitch: 0, pitchRange: 1.05, pauseMs: 140, volume: 1.0,
  showButton: true, persianOnly: true, dictionary: {},
};

async function getSettings() {
  const s = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
  const v = AvaVoices.byId(s.voice);
  return { ...s, engine: v.engine, model: v.model, speaker: v.speaker };
}

// Video dubbing has its own voice (default: Cilla Mini female) and uses that voice's own prosody preset.
let cillaInstalled = null;
async function hasCilla() {
  if (cillaInstalled === null) {
    cillaInstalled = await fetch(chrome.runtime.getURL(AvaVoices.CILLA_PROBE), { method: "HEAD" }).then((r) => r.ok, () => false);
  }
  return cillaInstalled;
}
async function getDubSettings() {
  const base = await getSettings();
  const { dubVoice } = await chrome.storage.sync.get({ dubVoice: AvaVoices.DEFAULT_DUB_VOICE });
  let v = AvaVoices.byId(dubVoice);
  if (v.engine === "cilla" && !(await hasCilla())) v = AvaVoices.byId("natural");
  return { ...base, voice: v.id, engine: v.engine, model: v.model, speaker: v.speaker,
           speed: v.speed, pitch: v.pitch, pitchRange: v.pitchRange, pauseMs: 0 };
}

// ---- translation for video dubbing (Google Translate, the engine behind YouTube's auto-translate).
// Caption text of a public video is sent; nothing else. Batched: many sentences per request.
async function translateBatch(texts, sl = "auto", tl = "fa") {
  const q = texts.map((t) => "q=" + encodeURIComponent(t)).join("&");
  try {
    const r = await fetch(`https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${sl}&tl=${tl}&${q}`);
    if (!r.ok) throw new Error("HTTP " + r.status);
    let data = await r.json();
    // one input -> ["text", "lang"] or "text"; several -> [["text","lang"], ...]
    if (texts.length === 1 && !Array.isArray(data[0])) data = [data];
    const out = data.map((x) => (Array.isArray(x) ? x[0] : x));
    if (out.length === texts.length && out.every((x) => typeof x === "string")) return out;
    throw new Error("unexpected shape");
  } catch (e) {
    // fallback endpoint, one request per sentence
    return Promise.all(texts.map(async (t) => {
      const r = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${tl}&dt=t`, {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "q=" + encodeURIComponent(t),
      });
      if (!r.ok) throw new Error("translate HTTP " + r.status);
      const d = await r.json();
      return (d[0] || []).map((x) => x[0]).join("");
    }));
  }
}

const NO_ENGINE = Symbol("no-engine");
let creating = null;
async function hasOffscreen() {
  const ctxs = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  return ctxs.length > 0;
}
async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ["AUDIO_PLAYBACK", "WORKERS"],
      justification: "Runs the offline Persian TTS model in a worker and plays the synthesized speech.",
    }).finally(() => { creating = null; });
  }
  await creating;
}

async function toOffscreen(msg, { create = false } = {}) {
  if (create) await ensureOffscreen();
  else if (!(await hasOffscreen())) return NO_ENGINE;
  return chrome.runtime.sendMessage({ ...msg, target: "offscreen" }).catch(() => undefined);
}

async function speak(text, tabId, frameId = 0, overrides = null) {
  text = (text || "").trim();
  if (!text) return;
  const settings = { ...(await getSettings()), ...(overrides || {}) };
  if (tabId != null) sendToTab(tabId, { type: "ava-state", state: "loading", index: 0, total: 0, sentence: "" }, frameId);
  await toOffscreen({ cmd: "speak", text, tabId, frameId, settings }, { create: true });
}

function sendToTab(tabId, msg, frameId = 0) {
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, msg, { frameId: frameId || 0 }).catch(() => {});
}

function setBadge(state) {
  const on = state === "playing" || state === "loading" || state === "paused";
  chrome.action.setBadgeBackgroundColor({ color: state === "paused" ? "#9a6b00" : "#0f7b6c" });
  chrome.action.setBadgeText({ text: on ? (state === "paused" ? "❚❚" : "▶") : "" });
}

let dubChain = Promise.resolve();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== "bg") return;

  // Events coming from the offscreen engine -> relay to the page (and popup listens directly).
  if (msg.event === "state") {
    setBadge(msg.state);
    sendToTab(msg.tabId, { type: "ava-state", ...msg }, msg.frameId);
    return;
  }

  if (msg.event === "dub") {
    sendToTab(msg.tabId, { type: "ava-dub", ...msg }, msg.frameId);
    return;
  }

  const tabId = sender.tab ? sender.tab.id : msg.tabId ?? null;
  const frameId = sender.tab ? sender.frameId : 0;

  // Video dubbing commands keep their order (start must reach the engine before the first prepare).
  if (typeof msg.cmd === "string" && msg.cmd.startsWith("dub-")) {
    dubChain = dubChain.then(async () => {
      if (msg.cmd === "dub-start") {
        const settings = await getDubSettings();
        await toOffscreen({ cmd: "dub-start", tabId, frameId, settings }, { create: true });
      } else {
        await toOffscreen({ ...msg });
      }
    }).catch(() => {});
    return;
  }

  switch (msg.cmd) {
    case "translate":
      translateBatch(msg.texts || [], msg.sl || "auto", "fa")
        .then((fa) => sendResponse({ ok: true, fa }), (e) => sendResponse({ ok: false, message: String(e.message || e) }));
      return true;
    case "speak": speak(msg.text, tabId, frameId); break;
    case "preview": { // popup voice card: speak a sample with that voice, without saving it
      const v = AvaVoices.byId(msg.voice);
      speak(msg.text, null, 0, { engine: v.engine, model: v.model, speaker: v.speaker, speed: v.speed, pitch: v.pitch, pitchRange: v.pitchRange, pauseMs: v.pauseMs });
      break;
    }
    case "stop": case "pause": case "resume": case "toggle":
      toOffscreen({ cmd: msg.cmd }).then((r) => { if (r === NO_ENGINE) sendToTab(tabId, { type: "ava-state", state: "stopped" }, frameId); });
      break;
    case "skip": toOffscreen({ cmd: "skip", delta: msg.delta }); break;
    case "status":
      toOffscreen({ cmd: "status" }).then((r) => sendResponse(r && r !== NO_ENGINE ? r : { active: false }));
      return true;
  }
});

// Live settings changes (speed/pitch/volume) apply to the reading in progress.
chrome.storage.onChanged.addListener(async (_changes, area) => {
  if (area !== "sync") return;
  toOffscreen({ cmd: "settings", settings: await getSettings(), dubSettings: await getDubSettings() });
});

// Tabs that were already open when the extension was installed/updated have no (or an orphaned)
// content script: inject a fresh one so the button works without a page refresh.
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*", "file:///*"] });
  await Promise.all(tabs.map(async (t) => {
    await chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["content.js"] }).catch(() => {});
    if (/^https:\/\/(www|m)\.youtube\.com\//.test(t.url || "")) {
      await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ["yt-main.js"], world: "MAIN" }).catch(() => {});
      await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ["yt-captions.js", "yt-dub.js"] }).catch(() => {});
    }
  }));
}

chrome.runtime.onInstalled.addListener(() => {
  injectIntoOpenTabs();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "ava-read", title: "خواندن با آوا 🔊", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "ava-read-page", title: "خواندن متن اصلی صفحه با آوا", contexts: ["page"] });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab) return;
  if (info.menuItemId === "ava-read") {
    // Prefer the content script's copy: it keeps line breaks (better sentence splitting).
    const frameId = info.frameId || 0;
    const r = await chrome.tabs.sendMessage(tab.id, { type: "ava-get-selection" }, { frameId }).catch(() => null);
    speak((r && r.text) || info.selectionText, tab.id, frameId);
  } else if (info.menuItemId === "ava-read-page") {
    const r = await chrome.tabs.sendMessage(tab.id, { type: "ava-get-article" }).catch(() => null);
    if (r && r.text) speak(r.text, tab.id);
  }
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === "stop-reading") { toOffscreen({ cmd: "stop" }); return; }
  if (command !== "read-selection" || !tab) return;
  const r = await chrome.tabs.sendMessage(tab.id, { type: "ava-get-selection" }).catch(() => null);
  if (r && r.text && r.text.trim()) speak(r.text, tab.id);
  else toOffscreen({ cmd: "toggle" }); // no selection: pause / resume
});

chrome.tabs.onRemoved.addListener((tabId) => { toOffscreen({ cmd: "stopIfTab", tabId }); });
