// Voices. Two engines:
//  - "ava":   tiny-ava ONNX (Parisa) + prosody presets kept in sync with VOICE_PRESETS in studio/server.py.
//             A newly trained speaker: drop its ONNX into models/ and add an entry with
//             model: "models/<file>.onnx", speaker: <index in its "voices">.
//  - "cilla": Cilla Mini (optional, bundled into cilla/ by setup_assets.py). speaker = the voice file name
//             in cilla/model/voices/. Speed/pitch are applied afterwards (dsp.js); "pitchRange" maps to
//             the sampling temperature (more expressive).
(function (root) {
  "use strict";
  const PARISA = "models/tiny-ava-parisa.onnx";
  const AVA = "ava", CILLA = "cilla";
  const VOICES = [
    { id: "natural",    name: "طبیعی",          desc: "پریسا — متعادل برای همه‌چیز",  engine: AVA, group: "tiny-ava", model: PARISA, speaker: 0, speed: 1.0,  pitch: 0.0,  pitchRange: 1.05, pauseMs: 140 },
    { id: "news",       name: "خبری و رسا",     desc: "کمی سریع‌تر، لحن محکم",        engine: AVA, group: "tiny-ava", model: PARISA, speaker: 0, speed: 1.15, pitch: -0.5, pitchRange: 1.15, pauseMs: 100 },
    { id: "story",      name: "آرام و داستانی", desc: "برای مقاله و کتاب طولانی",     engine: AVA, group: "tiny-ava", model: PARISA, speaker: 0, speed: 0.9,  pitch: -0.5, pitchRange: 1.2,  pauseMs: 220 },
    { id: "expressive", name: "پرانرژی",        desc: "زیرتر و پرحالت",               engine: AVA, group: "tiny-ava", model: PARISA, speaker: 0, speed: 1.05, pitch: 0.5,  pitchRange: 1.35, pauseMs: 120 },
    { id: "fast",       name: "سریع (۲×)",      desc: "مرور سریع متن",                engine: AVA, group: "tiny-ava", model: PARISA, speaker: 0, speed: 2.0,  pitch: 0.0,  pitchRange: 1.0,  pauseMs: 60 },
    { id: "cilla-voice1", name: "زن",            desc: "Cilla Mini — طبیعی‌تر، مدل سنگین‌تر", engine: CILLA, group: "Cilla Mini", speaker: "voice1", speed: 1.0, pitch: 0, pitchRange: 1.05, pauseMs: 150 },
    { id: "cilla-voice2", name: "مرد",           desc: "Cilla Mini — صدای مردانه",           engine: CILLA, group: "Cilla Mini", speaker: "voice2", speed: 1.0, pitch: 0, pitchRange: 1.05, pauseMs: 150 },
    { id: "cilla-parisa", name: "پریسا (Cilla)", desc: "Cilla Mini — گوینده‌ی پریسا",        engine: CILLA, group: "Cilla Mini", speaker: "parisa", speed: 1.0, pitch: 0, pitchRange: 1.05, pauseMs: 150 },
  ];
  const CILLA_SPEAKERS = VOICES.filter((v) => v.engine === CILLA).map((v) => v.speaker);
  const DEFAULT_VOICE = "natural";
  const DEFAULT_DUB_VOICE = "cilla-voice1"; // female, Cilla Mini (falls back to "natural" when not installed)
  const byId = (id) => VOICES.find((v) => v.id === id) || VOICES[0];
  const api = { VOICES, DEFAULT_VOICE, DEFAULT_DUB_VOICE, byId, CILLA_SPEAKERS, CILLA_PROBE: "cilla/model/config.json" };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AvaVoices = api;
})(typeof self !== "undefined" ? self : this);
