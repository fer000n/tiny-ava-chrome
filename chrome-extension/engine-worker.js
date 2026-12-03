// tiny-ava synthesis worker: persian-g2p-tiny (ByT5 ONNX) + tiny-ava-parisa ONNX.
// Everything is bundled inside the extension: no network access at all.
//
// Protocol (from offscreen.js):
//   {type:"load"}                                   -> {type:"ready"} | {type:"error"}
//   {type:"synth", reqId, text, speed, pitchShift, pitchRange}
//                                                   -> {type:"audio", reqId, audio, sampleRate}
//                                                    | {type:"cancelled", reqId} | {type:"error", reqId}
//   {type:"cancel", reqIds:[...]}  (handled immediately, aborts G2P decoding between steps)
"use strict";

importScripts("lib/ort.wasm.min.js");

const SAMPLE_RATE = 24000;
const PEAK = 0.99;
const MAX_TOKENS = 512;

const SYMBOLS = [
  "<pad>", "<bos>", "<eos>", "<sp>", "<unk>",
  "،", ".", "؟", "!", "؛", ":", "«", "»", "(", ")", "—", "…",
  "p", "b", "t", "d", "k", "ɡ", "q", "ʔ", "f", "v", "s", "z", "ʃ", "ʒ", "x", "h", "tʃ", "dʒ", "m", "n", "l", "r", "j",
  "a", "e", "o", "i", "u", "ɑ",
];
const BOS = "<bos>", EOS = "<eos>", SP = "<sp>", UNK = "<unk>";
const PUNCTUATION = new Set(SYMBOLS.slice(5, 17));
const VOWELS = new Set(["a", "e", "o", "i", "u", "ɑ"]);
const SYMBOL_TO_ID = Object.fromEntries(SYMBOLS.map((s, i) => [s, i]));
const PHONE_SET = new Set(SYMBOLS.slice(17));
const REPR1_TO_IPA = {
  a: "a", A: "ɑ", e: "e", o: "o", i: "i", u: "u",
  p: "p", b: "b", t: "t", d: "d", k: "k", g: "ɡ", q: "q", "?": "ʔ",
  f: "f", v: "v", s: "s", z: "z", S: "ʃ", Z: "ʒ", x: "x", h: "h",
  C: "tʃ", j: "dʒ", m: "m", n: "n", l: "l", r: "r", y: "j",
};

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8", { fatal: false });

let sessions = null;      // {enc, dec}  (shared G2P)
const ttsSessions = new Map(); // model path -> Promise<InferenceSession>
let loading = null;       // Promise while loading
const cancelled = new Set();
const g2pCache = new Map(); // clause -> repr1 (small LRU; repeated headings/phrases are common)
const G2P_CACHE_MAX = 512;

class Cancelled extends Error {}

function assetUrl(p) { return new URL(p, self.location.href).href; }

async function fetchBytes(p) {
  const r = await fetch(assetUrl(p));
  if (!r.ok) throw new Error(`Missing bundled file ${p} (HTTP ${r.status}). Run setup_assets.py.`);
  return new Uint8Array(await r.arrayBuffer());
}

const DEFAULT_MODEL = "models/tiny-ava-parisa.onnx";
const SESSION_OPTS = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };

function ttsSession(model) {
  model = model || DEFAULT_MODEL;
  if (!ttsSessions.has(model)) {
    const p = fetchBytes(model).then((b) => ort.InferenceSession.create(b, SESSION_OPTS));
    p.catch(() => ttsSessions.delete(model));
    ttsSessions.set(model, p);
  }
  return ttsSessions.get(model);
}

function load(model) {
  if (sessions) return ttsSession(model).then(() => {});
  if (loading) return loading;
  loading = (async () => {
    ort.env.wasm.wasmPaths = assetUrl("lib/");
    ort.env.wasm.numThreads = 1; // no SharedArrayBuffer/cross-origin isolation needed
    const [encB, decB] = await Promise.all([fetchBytes("models/g2p_encoder.onnx"), fetchBytes("models/g2p_decoder.onnx")]);
    const enc = await ort.InferenceSession.create(encB, SESSION_OPTS);
    const dec = await ort.InferenceSession.create(decB, SESSION_OPTS);
    sessions = { enc, dec };
  })();
  loading.catch(() => { loading = null; });
  return Promise.all([loading, ttsSession(model)]).then(() => {});
}

function ensureTerminalMark(s) {
  s = s.trim();
  if (!s) return s;
  return ".!؟?…،,;؛:".includes(s.slice(-1)) ? s : s + ".";
}

function splitPunctChunks(text) {
  const pieces = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (!PUNCTUATION.has(text[i])) continue;
    const seg = text.slice(start, i).trim();
    if (seg) pieces.push([false, seg]);
    pieces.push([true, text[i]]);
    start = i + 1;
  }
  const tail = text.slice(start).trim();
  if (tail) pieces.push([false, tail]);
  return pieces;
}

function byt5Encode(text) {
  const bytes = utf8Enc.encode(text);
  const out = new BigInt64Array(bytes.length + 1);
  for (let i = 0; i < bytes.length; i++) out[i] = BigInt(bytes[i] + 3);
  out[bytes.length] = 1n;
  return out;
}

function byt5Decode(ids) {
  const bytes = [];
  for (const id of ids) if (id >= 3 && id <= 258) bytes.push(id - 3);
  return utf8Dec.decode(new Uint8Array(bytes)).trim();
}

async function g2pClause(clause, reqId) {
  const hit = g2pCache.get(clause);
  if (hit !== undefined) { g2pCache.delete(clause); g2pCache.set(clause, hit); return hit; }

  const { enc, dec } = sessions;
  const inIds = byt5Encode(clause);
  const n = inIds.length;
  const attn = new ort.Tensor("int64", new BigInt64Array(n).fill(1n), [1, n]);
  const encOut = await enc.run({ input_ids: new ort.Tensor("int64", inIds, [1, n]), attention_mask: attn });
  const hidden = encOut.encoder_hidden_states;
  const maxLen = Math.min(512, n * 3 + 16);

  const ids = [0];
  for (let step = 0; step < maxLen; step++) {
    if (cancelled.has(reqId)) throw new Cancelled();
    const out = await dec.run({
      decoder_input_ids: new ort.Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
      encoder_hidden_states: hidden,
      encoder_attention_mask: attn,
    });
    const logits = out.logits.data, vocab = out.logits.dims[2], off = (ids.length - 1) * vocab;
    let best = 0, bestV = -Infinity;
    for (let v = 0; v < vocab; v++) if (logits[off + v] > bestV) { bestV = logits[off + v]; best = v; }
    if (best === 1) break;
    ids.push(best);
  }
  const repr1 = byt5Decode(ids.slice(1));
  g2pCache.set(clause, repr1);
  if (g2pCache.size > G2P_CACHE_MAX) g2pCache.delete(g2pCache.keys().next().value);
  return repr1;
}

function repr1ToWords(repr1) {
  const words = [];
  for (const rawW of repr1.trim().split(/\s+/)) {
    if (!rawW) continue;
    const m = rawW.match(/^(.*?)-(ye|e)$/);
    let stem = m && m[1] ? m[1].replace(/-/g, "") : rawW.replace(/-/g, "");
    const ez = m && m[1] ? m[2] : "";
    if (stem.length >= 2 && stem[0] === "?" && "aAeoiu".includes(stem[1])) stem = stem.slice(1);
    const phones = [];
    for (const ch of stem) if (REPR1_TO_IPA[ch]) phones.push([REPR1_TO_IPA[ch], 0]);
    for (let i = phones.length - 1; i >= 0; i--) if (VOWELS.has(phones[i][0])) { phones[i][1] = 1; break; }
    for (const ch of ez) {
      const ipa = REPR1_TO_IPA[ch];
      if (ipa) phones.push([ipa, VOWELS.has(ipa) ? 2 : 0]);
    }
    if (phones.length) words.push(phones);
  }
  return words;
}

async function phonemize(sentence, reqId) {
  const chunks = splitPunctChunks(ensureTerminalMark(sentence));
  const syms = [BOS], stress = [0];
  for (const [isPunct, val] of chunks) {
    if (isPunct) {
      if (syms[syms.length - 1] !== val && val in SYMBOL_TO_ID) { syms.push(val); stress.push(0); }
      continue;
    }
    const words = repr1ToWords(await g2pClause(val, reqId));
    for (const w of words) {
      const prev = syms[syms.length - 1];
      if (PHONE_SET.has(prev) || prev === UNK) { syms.push(SP); stress.push(0); }
      for (const [ph, lvl] of w) {
        if (PHONE_SET.has(ph)) { syms.push(ph); stress.push(lvl); } else { syms.push(UNK); stress.push(0); }
      }
    }
  }
  syms.push(EOS); stress.push(0);
  if (!syms.some((s) => PHONE_SET.has(s))) return null;
  return { ids: syms.map((s) => SYMBOL_TO_ID[s]), stress };
}

async function tts(ph, v) {
  const n = ph.ids.length;
  const sess = await ttsSession(v.model);
  const out = await sess.run({
    tokens: new ort.Tensor("int64", BigInt64Array.from(ph.ids.map(BigInt)), [1, n]),
    stress: new ort.Tensor("int64", BigInt64Array.from(ph.stress.map(BigInt)), [1, n]),
    voice: new ort.Tensor("int64", BigInt64Array.from([BigInt(v.speaker | 0)]), [1]),
    speed: new ort.Tensor("float32", Float32Array.from([v.speed]), [1]),
    pitch_shift: new ort.Tensor("float32", Float32Array.from([v.pitchShift]), [1]),
    pitch_range: new ort.Tensor("float32", Float32Array.from([v.pitchRange]), [1]),
  });
  return out.audio.data;
}

function limitPeak(wave) {
  let max = 0;
  for (let i = 0; i < wave.length; i++) { const a = Math.abs(wave[i]); if (a > max) max = a; }
  const out = new Float32Array(wave);
  if (max > PEAK) { const k = PEAK / max; for (let i = 0; i < out.length; i++) out[i] *= k; }
  return out;
}

function concat(waves) {
  const len = waves.reduce((a, w) => a + w.length, 0);
  const out = new Float32Array(len);
  let off = 0;
  for (const w of waves) { out.set(w, off); off += w.length; }
  return out;
}

async function synthesize(msg) {
  const { reqId, text } = msg;
  const clamp = (x, a, b, d) => Math.min(b, Math.max(a, Number.isFinite(x) ? x : d));
  const v = {
    model: msg.model || DEFAULT_MODEL, speaker: msg.speaker | 0,
    speed: clamp(msg.speed, 0.5, 2.8, 1), pitchShift: clamp(msg.pitchShift, -0.35, 0.35, 0), pitchRange: clamp(msg.pitchRange, 0.6, 1.5, 1.05),
  };
  await load(v.model);
  if (cancelled.has(reqId)) throw new Cancelled();
  let ph = await phonemize(text, reqId);
  if (!ph) return new Float32Array(0);
  if (ph.ids.length <= MAX_TOKENS) return limitPeak(await tts(ph, v));
  // Safety net: too many phones for one pass -> synthesize halves and join.
  const words = text.split(/\s+/), half = Math.ceil(words.length / 2);
  const parts = [];
  for (const piece of [words.slice(0, half).join(" "), words.slice(half).join(" ")]) {
    if (cancelled.has(reqId)) throw new Cancelled();
    const p = await phonemize(piece, reqId);
    if (p) parts.push(await tts({ ids: p.ids.slice(0, MAX_TOKENS), stress: p.stress.slice(0, MAX_TOKENS) }, v));
  }
  return limitPeak(concat(parts));
}

// Jobs run strictly one at a time (ORT sessions must not run concurrently).
let chain = Promise.resolve();

self.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === "cancel") {
    for (const id of msg.reqIds || []) cancelled.add(id);
    return;
  }
  if (msg.type === "load") {
    chain = chain.then(() => load(msg.model))
      .then(() => postMessage({ type: "ready" }))
      .catch((e) => postMessage({ type: "error", message: String(e && e.message || e) }));
    return;
  }
  if (msg.type === "synth") {
    chain = chain.then(async () => {
      const t0 = performance.now();
      try {
        if (cancelled.has(msg.reqId)) throw new Cancelled();
        const audio = await synthesize(msg);
        postMessage({ type: "audio", reqId: msg.reqId, audio, sampleRate: SAMPLE_RATE, ms: performance.now() - t0 }, [audio.buffer]);
      } catch (e) {
        if (e instanceof Cancelled) postMessage({ type: "cancelled", reqId: msg.reqId });
        else postMessage({ type: "error", reqId: msg.reqId, message: String(e && e.message || e) });
      } finally {
        cancelled.delete(msg.reqId);
      }
    });
  }
};
