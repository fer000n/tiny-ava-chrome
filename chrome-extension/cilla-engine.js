// Cilla Mini engine adapter (ES module, imported lazily by offscreen.js only when a Cilla voice is used).
// Model: 18M-param flow LM + Mimi codec running in WebAssembly via the bundled phonon-tts package.
// Files live in cilla/ (copied by setup_assets.py from the cilla-mini space).
import * as P from "./cilla/web/persian.js";
import { PhononTTS } from "./cilla/web/vendor/phonon-tts/index.js";

export const SAMPLE_RATE = 24000;
const url = (p) => chrome.runtime.getURL(p);

let tts = null;
let counter = null;
let loading = null;

export function load(voiceNames) {
  if (tts) return Promise.resolve(tts);
  if (loading) return loading;
  loading = (async () => {
    const tok = await (await fetch(url("cilla/model/tokenizer.json"))).json();
    counter = P.makeTokenCounter(tok);
    const voices = {};
    for (const v of voiceNames) voices[v] = url(`cilla/model/voices/${v}.safetensors`);
    tts = await PhononTTS.load({
      lang: "none",            // Persian normalization is done here (persian.js), as in the Cilla web page
      quant: "f32",
      device: "cpu",
      threads: "auto",          // >1 only when the offscreen page is cross-origin isolated (see manifest)
      cache: false,             // files are already inside the extension
      model: {
        weights: { f32: url("cilla/model/model.safetensors") },
        tokenizer: url("cilla/model/tokenizer.json"),
        config: url("cilla/model/config.json"),
        voices,
        defaultVoice: voiceNames[0],
      },
      voices: voiceNames,
    });
    return tts;
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

export function info() {
  return tts ? { threads: tts.threads, threadsReason: tts.threadsReason, device: tts.device } : null;
}

// One of our sentences -> Cilla pieces (<= 80 BPE tokens each) -> cleaned, joined PCM.
export async function synth(text, { voice, temperature = 0.3, seed = 1, signal } = {}) {
  const pieces = P.textToPieces(text, counter);
  const out = [];
  for (let i = 0; i < pieces.length; i++) {
    if (signal && signal.aborted) throw new DOMException("cancelled", "AbortError");
    const pcm = await tts.synth(pieces[i], { voice, temperature, seed: seed + i, signal });
    out.push(P.cleanStart(P.trimSilence(pcm, SAMPLE_RATE), SAMPLE_RATE));
  }
  return P.joinPieces(out, SAMPLE_RATE);
}
