"use strict";

const { VOICES, DEFAULT_VOICE, byId } = AvaVoices;
const PROSODY = ["speed", "pitch", "pitchRange", "pauseMs"];
const DEFAULTS = {
  voice: DEFAULT_VOICE, speed: 1.0, pitch: 0, pitchRange: 1.05, pauseMs: 140, volume: 1.0,
  showButton: true, persianOnly: true, dictionary: {},
};
const PREVIEW_TEXT = "سلام، من آوا هستم. این نمونه‌ای از صدای من است.";

const $ = (id) => document.getElementById(id);
const fa = (s) => String(s).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
const fmt = {
  speed: (v) => fa(Number(v).toFixed(2)) + "×",
  pitch: (v) => (v > 0 ? "+" : "") + fa(Number(v).toFixed(1)),
  pitchRange: (v) => fa(Number(v).toFixed(2)),
  pauseMs: (v) => fa(Math.round(v)) + " ms",
  volume: (v) => fa(Math.round(v * 100)) + "٪",
};

let current = { ...DEFAULTS };
let cillaAvailable = false;

function dictToText(d) { return Object.entries(d || {}).map(([k, v]) => `${k} = ${v}`).join("\n"); }
function textToDict(t) {
  const d = {};
  for (const line of t.split("\n")) {
    const i = line.indexOf("=");
    if (i < 1) continue;
    const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim();
    if (k && v) d[k] = v;
  }
  return d;
}

function setSlider(k, v) { $(k).value = v; $(k + "Val").textContent = fmt[k](v); }

function isCustom() {
  const v = byId(current.voice);
  return PROSODY.some((k) => Math.abs(Number(current[k]) - Number(v[k])) > 1e-6);
}

function renderVoices() {
  const box = $("voices");
  box.textContent = "";
  let group = null;
  for (const v of VOICES) {
    if (v.engine === "cilla" && !cillaAvailable) continue;
    if (v.group !== group) {
      group = v.group;
      const h = document.createElement("div");
      h.className = "group";
      h.textContent = v.engine === "cilla" ? "Cilla Mini — طبیعی‌تر (مدل ۱۰۷ مگابایتی)" : "tiny-ava — سبک و سریع";
      box.appendChild(h);
    }
    const row = document.createElement("div");
    row.className = "voice";
    row.setAttribute("role", "radio");
    row.setAttribute("tabindex", "0");
    row.setAttribute("aria-checked", String(v.id === current.voice));
    row.innerHTML = `<span class="dot"></span><span class="meta"><b></b><small></small></span><button type="button" title="پیش‌نمایش" aria-label="پیش‌نمایش">▶</button>`;
    row.querySelector("b").textContent = v.name;
    row.querySelector("small").textContent = v.desc;
    row.title = v.desc;
    row.querySelector("button").addEventListener("click", (e) => {
      e.stopPropagation();
      chrome.runtime.sendMessage({ target: "bg", cmd: "preview", voice: v.id, text: PREVIEW_TEXT });
      $("status").textContent = "پیش‌نمایش «" + v.name + "»…";
    });
    const choose = () => {
      const patch = { voice: v.id };
      for (const k of PROSODY) patch[k] = v[k];
      Object.assign(current, patch);
      chrome.storage.sync.set(patch);
      for (const k of PROSODY) setSlider(k, v[k]);
      renderVoices();
    };
    row.addEventListener("click", choose);
    row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(); } });
    box.appendChild(row);
  }
  $("custom").hidden = !isCustom();
}

async function init() {
  current = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
  cillaAvailable = await fetch(chrome.runtime.getURL(AvaVoices.CILLA_PROBE), { method: "HEAD" }).then((r) => r.ok, () => false);
  for (const k of [...PROSODY, "volume"]) {
    const el = $(k);
    setSlider(k, current[k]);
    el.addEventListener("input", () => { $(k + "Val").textContent = fmt[k](el.value); });
    el.addEventListener("change", () => {
      current[k] = Number(el.value);
      chrome.storage.sync.set({ [k]: current[k] });
      $("custom").hidden = !isCustom();
    });
  }
  renderVoices();

  // YouTube dubbing
  const dub = await chrome.storage.sync.get({ dubVoice: AvaVoices.DEFAULT_DUB_VOICE, dubDuck: 0.2 });
  const sel = $("dubVoice");
  for (const v of VOICES) {
    if (v.engine === "cilla" && !cillaAvailable) continue;
    sel.add(new Option(`${v.name} — ${v.group}`, v.id));
  }
  sel.value = [...sel.options].some((o) => o.value === dub.dubVoice) ? dub.dubVoice : "natural";
  sel.addEventListener("change", () => chrome.storage.sync.set({ dubVoice: sel.value }));
  const duckFmt = (v) => fa(Math.round(v * 100)) + "٪";
  $("dubDuck").value = dub.dubDuck;
  $("dubDuckVal").textContent = duckFmt(dub.dubDuck);
  $("dubDuck").addEventListener("input", () => { $("dubDuckVal").textContent = duckFmt($("dubDuck").value); });
  $("dubDuck").addEventListener("change", () => chrome.storage.sync.set({ dubDuck: Number($("dubDuck").value) }));

  for (const k of ["showButton", "persianOnly"]) {
    $(k).checked = !!current[k];
    $(k).addEventListener("change", () => chrome.storage.sync.set({ [k]: $(k).checked }));
  }
  $("dict").value = dictToText(current.dictionary);
  $("saveDict").addEventListener("click", async () => {
    await chrome.storage.sync.set({ dictionary: textToDict($("dict").value) });
    $("saveDict").textContent = "ذخیره شد ✓";
    setTimeout(() => { $("saveDict").textContent = "ذخیره دیکشنری"; }, 1500);
  });

  $("speak").addEventListener("click", () => {
    chrome.runtime.sendMessage({ target: "bg", cmd: "speak", text: $("text").value, tabId: null });
    $("status").textContent = "در حال آماده‌سازی…";
  });
  $("stop").addEventListener("click", () => chrome.runtime.sendMessage({ target: "bg", cmd: "stop" }));
}

// The offscreen engine broadcasts state; show it here too.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== "bg" || msg.event !== "state") return;
  const st = $("status");
  if (msg.state === "loading") st.textContent = msg.total ? `ساخت ${fa(msg.index + 1)}/${fa(msg.total)}…` : "در حال آماده‌سازی…";
  else if (msg.state === "playing") st.textContent = `پخش ${fa(msg.index + 1)}/${fa(msg.total)}`;
  else if (msg.state === "paused") st.textContent = "مکث";
  else if (msg.state === "error") st.textContent = "خطا: " + (msg.message || "");
  else st.textContent = "";
});

init();
