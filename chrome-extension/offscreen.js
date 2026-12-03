// tiny-ava reading controller (runs in the extension's offscreen document).
//
// Pipeline: sentence-by-sentence with exactly ONE sentence of look-ahead.
//   - synthesize sentence i, start playing it
//   - while i plays, synthesize i+1 (and nothing beyond)
//   - stop / skip cancels in-flight work, so no compute is wasted on text the user never hears.
"use strict";

const IDLE_CLOSE_MS = 5 * 60 * 1000; // free ~150 MB of model RAM when unused
const SENTENCE_GAP_S = 0.12;
const SENTENCE_TIMEOUT_MS = 30000; // a sentence not ready by then is skipped

const worker = new Worker("engine-worker.js");
const pending = new Map(); // reqId -> {resolve, reject}
let reqSeq = 0;
let engineReady = false;

worker.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === "ready") { engineReady = true; return; }
  const p = pending.get(m.reqId);
  if (!p) {
    if (m.type === "error" && m.reqId == null) broadcastError(m.message);
    return;
  }
  pending.delete(m.reqId);
  if (m.type === "audio") p.resolve(m);
  else if (m.type === "cancelled") p.reject(Object.assign(new Error("cancelled"), { cancelled: true }));
  else p.reject(new Error(m.message || "synthesis failed"));
};
worker.onerror = (e) => broadcastError(e.message || "engine worker crashed");

// ---------------------------------------------------------------- Cilla Mini (lazy, optional)
let cillaMod = null;
function cillaEngine() {
  if (!cillaMod) {
    cillaMod = import("./cilla-engine.js").then(async (m) => { await m.load(AvaVoices.CILLA_SPEAKERS); trace("cilla-ready", m.info()); return m; });
    cillaMod.catch(() => { cillaMod = null; });
  }
  return cillaMod;
}

function requestCilla(text, settings) {
  const reqId = ++reqSeq;
  const ac = new AbortController();
  const job = { reqId, done: false, abort: () => ac.abort() };
  job.promise = (async () => {
    const t0 = performance.now();
    let eng;
    try { eng = await cillaEngine(); } catch (e) {
      throw Object.assign(new Error("موتور Cilla Mini بارگذاری نشد (setup_assets.py را اجرا کنید): " + (e && e.message || e)), { fatal: true });
    }
    if (ac.signal.aborted) throw new DOMException("cancelled", "AbortError");
    // "expressiveness" slider -> sampling temperature (0.3 is Cilla's default)
    const temperature = Math.min(0.8, Math.max(0.05, 0.3 + (settings.pitchRange - 1.05) * 0.8));
    let audio = await eng.synth(text, { voice: settings.speaker, temperature, seed: 1, signal: ac.signal });
    if (settings.speed !== 1 || settings.pitch !== 0) audio = AvaDSP.adjust(audio, settings.speed, settings.pitch, eng.SAMPLE_RATE);
    return { audio, sampleRate: eng.SAMPLE_RATE, ms: performance.now() - t0 };
  })().catch((e) => {
    if (ac.signal.aborted && !e.fatal) throw Object.assign(new Error("cancelled"), { cancelled: true });
    throw e;
  });
  job.promise.then(() => { job.done = true; }, () => {});
  return job;
}

function requestSynth(text, settings) {
  if (settings.engine === "cilla") return requestCilla(text, settings);
  const reqId = ++reqSeq;
  const promise = new Promise((resolve, reject) => pending.set(reqId, { resolve, reject }));
  const job = { reqId, promise, done: false };
  promise.then(() => { job.done = true; }, () => {}); // also silences unhandled rejections
  worker.postMessage({
    type: "synth", reqId, text,
    model: settings.model, speaker: settings.speaker,
    speed: settings.speed,
    pitchShift: settings.pitch * 0.058,
    pitchRange: settings.pitchRange,
  });
  return job;
}

// Lightweight trace events (ignored by the service worker; used by tests / debugging).
function trace(kind, data) {
  chrome.runtime.sendMessage({ target: "bg", event: "trace", kind, t: Math.round(performance.now()), ...data }).catch(() => {});
}

function cancelJobs(jobs) {
  for (const j of jobs) if (!j.done) trace("cancel", { i: j.i });
  for (const j of jobs) if (j.abort) j.abort();
  const ids = jobs.filter((j) => !j.abort).map((j) => j.reqId);
  if (ids.length) worker.postMessage({ type: "cancel", reqIds: ids });
}

// ---------------------------------------------------------------- audio
let audioCtx = null;
function ctx() {
  if (!audioCtx) audioCtx = new AudioContext({ latencyHint: "playback" });
  return audioCtx;
}

function playWave(s, wave, sampleRate) {
  return new Promise((resolve) => {
    const c = ctx();
    const buf = c.createBuffer(1, wave.length, sampleRate);
    buf.copyToChannel(wave, 0);
    const src = c.createBufferSource();
    src.buffer = buf;
    const gain = c.createGain();
    gain.gain.value = s.settings.volume;
    src.connect(gain).connect(c.destination);
    let done = false;
    const finish = (how) => { if (!done) { done = true; s.stopCurrent = null; resolve(how); } };
    src.onended = () => setTimeout(() => finish("ended"), s.settings.pauseMs ?? SENTENCE_GAP_S * 1000);
    s.stopCurrent = () => { try { src.onended = null; src.stop(); } catch (_) {} finish("interrupted"); };
    src.start();
  });
}

// ---------------------------------------------------------------- session
let session = null;
let idleTimer = null;

function touchIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!session && !dub) window.close(); }, IDLE_CLOSE_MS);
}

function emit(s, state, extra = {}) {
  chrome.runtime.sendMessage({
    target: "bg", event: "state", tabId: s.tabId, frameId: s.frameId, sessionId: s.id, state,
    index: s.index, total: s.sentences.length, sentence: s.sentences[s.index] || "",
    paused: audioCtx ? audioCtx.state === "suspended" : false,
    ...extra,
  }).catch(() => {});
}

function broadcastError(message) {
  const s = session;
  chrome.runtime.sendMessage({ target: "bg", event: "state", tabId: s ? s.tabId : null, frameId: s ? s.frameId : 0, state: "error", message }).catch(() => {});
  if (s) endSession(s, false);
}

function getJob(s, i) {
  let j = s.jobs.get(i);
  if (!j) {
    const text = AvaText.normalize(s.sentences[i], { dictionary: s.settings.dictionary });
    j = requestSynth(text, s.settings);
    j.i = i;
    trace("synth-start", { i });
    j.promise.then((r) => trace("synth-done", { i, ms: Math.round(r.ms), audioMs: Math.round((r.audio.length / r.sampleRate) * 1000) }), () => {});
    s.jobs.set(i, j);
  }
  return j;
}

// Keep only jobs for the current sentence and the one right after it.
function prune(s) {
  const drop = [];
  for (const [i, j] of s.jobs) if (i !== s.index && i !== s.index + 1) { drop.push(j); s.jobs.delete(i); }
  cancelJobs(drop);
}

async function run(s) {
  while (session === s && s.index < s.sentences.length) {
    const i = s.index;
    prune(s);
    const job = getJob(s, i);
    if (!job.done) emit(s, "loading");
    let res;
    let watchdog = null;
    try {
      // Never stall the reading on one sentence: give up on it after SENTENCE_TIMEOUT_MS.
      const limit = new Promise((_, rej) => {
        watchdog = setTimeout(() => rej(Object.assign(new Error("timeout"), { timeout: true })), SENTENCE_TIMEOUT_MS);
      });
      res = await Promise.race([job.promise, limit]);
    } catch (e) {
      if (session !== s) return;
      if (e.cancelled) continue;            // user skipped while we were synthesizing
      if (e.fatal) { broadcastError(e.message); return; }
      if (e.timeout) { cancelJobs([job]); s.jobs.delete(i); }
      console.warn("tiny-ava: sentence failed, skipping:", e);
      if (s.index === i) s.index++;
      continue;
    } finally {
      clearTimeout(watchdog);
    }
    if (session !== s) return;
    if (s.index !== i) continue;            // skipped while waiting
    // Look-ahead: build exactly the next sentence while this one plays.
    if (i + 1 < s.sentences.length) getJob(s, i + 1);
    if (!res.audio.length) { s.jobs.delete(i); s.index++; continue; }
    emit(s, "playing");
    trace("play", { i });
    await playWave(s, res.audio, res.sampleRate);
    if (session !== s) return;
    s.jobs.delete(i);
    if (s.index === i) s.index++;           // natural advance (a skip already moved the index)
  }
  if (session === s) endSession(s, true);
}

function endSession(s, finished) {
  if (session !== s) return;
  session = null;
  cancelJobs([...s.jobs.values()]);
  s.jobs.clear();
  if (s.stopCurrent) s.stopCurrent();
  emit(s, finished ? "done" : "stopped");
  touchIdle();
}

async function speak(text, tabId, frameId, settings) {
  if (session) endSession(session, false);
  const sentences = AvaText.splitSentences(AvaText.stripNoise(text), 180, 70);
  const s = { id: Date.now(), tabId, frameId, settings, sentences, index: 0, jobs: new Map(), stopCurrent: null };
  if (!sentences.length) {
    chrome.runtime.sendMessage({ target: "bg", event: "state", tabId, frameId, state: "error", message: "متن قابل خواندنی پیدا نشد." }).catch(() => {});
    return;
  }
  session = s;
  clearTimeout(idleTimer);
  const c = ctx();
  if (c.state === "suspended") await c.resume();
  run(s);
}

function skip(delta) {
  const s = session;
  if (!s) return;
  const target = Math.max(0, Math.min(s.sentences.length - 1, s.index + delta));
  if (target === s.index && delta !== 0) return;
  s.index = target;
  prune(s);
  if (s.stopCurrent) s.stopCurrent();
}

async function setPaused(paused) {
  if (!session || !audioCtx) return;
  if (paused) await audioCtx.suspend(); else await audioCtx.resume();
  emit(session, paused ? "paused" : "playing");
}

// ---------------------------------------------------------------- video dubbing (YouTube)
// The content script owns the timing (it watches video.currentTime); this side only
//   prepare(key, text)  -> synthesize ahead of time, report the duration
//   play(key, rate)     -> play now, time-compressed by `rate` (pitch kept) so it fits the cue slot
// Audio has its own AudioContext so pausing the video never touches selection reading and vice versa.
let dub = null;
let dubCtx = null;

function dubEmit(kind, data = {}) {
  if (!dub) return;
  chrome.runtime.sendMessage({ target: "bg", event: "dub", tabId: dub.tabId, frameId: dub.frameId, kind, ...data }).catch(() => {});
}

function dubStopAudio() {
  if (dub && dub.src) { try { dub.src.onended = null; dub.src.stop(); } catch (_) {} dub.src = null; }
}

function dubEnd() {
  if (!dub) return;
  dubStopAudio();
  cancelJobs([...dub.jobs.values()]);
  dub = null;
  touchIdle();
}

const dubHandlers = {
  "dub-start"(msg) {
    if (session) endSession(session, false);
    if (dub) dubEnd();
    dub = { tabId: msg.tabId, frameId: msg.frameId, settings: msg.settings, jobs: new Map(), ready: new Map(), src: null };
    clearTimeout(idleTimer);
    if (!dubCtx) dubCtx = new AudioContext({ latencyHint: "interactive" });
    dubCtx.resume();
  },
  "dub-prepare"(msg) {
    if (!dub || dub.jobs.has(msg.key) || dub.ready.has(msg.key)) return;
    const d = dub;
    const text = AvaText.normalize(AvaText.stripNoise(msg.text), { dictionary: d.settings.dictionary });
    if (!text) { dubEmit("failed", { key: msg.key }); return; }
    const job = requestSynth(text, d.settings);
    d.jobs.set(msg.key, job);
    job.promise.then((r) => {
      if (dub !== d || d.jobs.get(msg.key) !== job) return;
      d.jobs.delete(msg.key);
      d.ready.set(msg.key, r);
      dubEmit("ready", { key: msg.key, durMs: Math.round((r.audio.length / r.sampleRate) * 1000), synthMs: Math.round(r.ms) });
    }, (e) => {
      if (dub !== d || d.jobs.get(msg.key) !== job) return;
      d.jobs.delete(msg.key);
      if (!e.cancelled) dubEmit("failed", { key: msg.key, message: String(e.message || e) });
    });
  },
  "dub-cancel"(msg) {
    if (!dub) return;
    const drop = [];
    for (const k of msg.keys || []) {
      const j = dub.jobs.get(k);
      if (j) { drop.push(j); dub.jobs.delete(k); }
      dub.ready.delete(k);
    }
    cancelJobs(drop);
  },
  "dub-play"(msg) {
    if (!dub) return;
    const r = dub.ready.get(msg.key);
    if (!r) { dubEmit("failed", { key: msg.key, message: "not ready" }); return; }
    dubStopAudio();
    const rate = Math.max(1, Math.min(2.5, msg.rate || 1));
    const wave = rate > 1.02 ? AvaDSP.timeStretch(r.audio, rate, r.sampleRate) : r.audio;
    const buf = dubCtx.createBuffer(1, wave.length, r.sampleRate);
    buf.copyToChannel(wave, 0);
    const src = dubCtx.createBufferSource();
    src.buffer = buf;
    const gain = dubCtx.createGain();
    gain.gain.value = dub.settings.volume ?? 1;
    src.connect(gain).connect(dubCtx.destination);
    const d = dub;
    src.onended = () => { if (dub === d && d.src === src) { d.src = null; dubEmit("ended", { key: msg.key }); } };
    d.src = src;
    if (dubCtx.state === "suspended") dubCtx.resume();
    src.start();
    d.ready.delete(msg.key); // one-shot: free memory
    dubEmit("playing", { key: msg.key, durMs: Math.round((wave.length / r.sampleRate) * 1000) });
  },
  "dub-stop-audio"() { dubStopAudio(); },
  "dub-pause"() { if (dubCtx) dubCtx.suspend(); },
  "dub-resume"() { if (dubCtx) dubCtx.resume(); },
  "dub-end"() { dubEnd(); },
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== "offscreen") return;
  if (dubHandlers[msg.cmd]) { dubHandlers[msg.cmd](msg); return; }
  switch (msg.cmd) {
    case "speak": speak(msg.text, msg.tabId, msg.frameId, msg.settings); break;
    case "stop": if (session) endSession(session, false); break;
    case "stopIfTab":
      if (session && session.tabId === msg.tabId) endSession(session, false);
      if (dub && dub.tabId === msg.tabId) dubEnd();
      break;
    case "pause": setPaused(true); break;
    case "resume": setPaused(false); break;
    case "toggle": if (session) setPaused(audioCtx && audioCtx.state !== "suspended"); break;
    case "skip": skip(msg.delta | 0); break;
    case "settings":
      // Prosody changes apply from the next synthesized sentence; a voice-model change drops the look-ahead.
      if (dub && msg.dubSettings) dub.settings = msg.dubSettings;
      if (session) {
        const modelChanged = session.settings.engine !== msg.settings.engine || session.settings.model !== msg.settings.model || session.settings.speaker !== msg.settings.speaker;
        session.settings = msg.settings;
        if (modelChanged) { const nxt = session.jobs.get(session.index + 1); if (nxt) { cancelJobs([nxt]); session.jobs.delete(session.index + 1); } }
      }
      break; // applies from the next synthesized sentence
    case "status":
      sendResponse(session ? { active: true, tabId: session.tabId, index: session.index, total: session.sentences.length,
        paused: audioCtx && audioCtx.state === "suspended" } : { active: false });
      return true;
  }
});

// Warm up the (small) tiny-ava engine as soon as the document exists; Cilla loads on first use.
worker.postMessage({ type: "load" });
touchIdle();
