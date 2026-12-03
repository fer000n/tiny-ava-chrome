// tiny-ava text front-end: Persian normalization, number verbalization, sentence splitting.
// JS port of studio/normalizer.py. Works as a classic browser script (window.AvaText)
// and as a CommonJS module (for Node tests).
(function (root) {
  "use strict";

  const CHAR_MAP = {
    "ي": "ی", "ى": "ی", "ك": "ک", "ة": "ه",
    "ۀ": "ه", "أ": "ا", "إ": "ا", "ٱ": "ا",
    " ": " ", ",": "،", "?": "؟", ";": "؛", "–": "—", "―": "—", '"': "«",
    "“": "«", "”": "»",
  };
  const DROP_CHARS = new Set(["ـ", "​", "‍", "﻿", "‎", "‏"]);

  const ENGLISH_WORDS = {
    "wi-fi": "وای‌فای", wifi: "وای‌فای", bluetooth: "بلوتوث", whatsapp: "واتساپ",
    telegram: "تلگرام", instagram: "اینستاگرام", youtube: "یوتیوب", chrome: "کروم",
    google: "گوگل", android: "اندروید", windows: "ویندوز", iphone: "آیفون",
    email: "ایمیل", gmail: "جیمیل", gps: "جی‌پی‌اس", vpn: "وی‌پی‌ان", sms: "اس‌ام‌اس",
    usb: "یو‌اس‌بی", pdf: "پی‌دی‌اف", mp3: "ام‌پی‌تری", ai: "اِی‌آی", tts: "تی‌تی‌اس",
    cpu: "سی‌پی‌یو", gpu: "جی‌پی‌یو", api: "اِی‌پی‌آی", python: "پایتون", ok: "اوکی",
    online: "آنلاین", offline: "آفلاین", download: "دانلود", upload: "آپلود",
    chatgpt: "چت جی‌پی‌تی", claude: "کلود", openai: "اوپن اِی‌آی", internet: "اینترنت",
    "tiny-ava": "تاینی آوا",
  };

  const ONES = ["", "یک", "دو", "سه", "چهار", "پنج", "شش", "هفت", "هشت", "نه"];
  const TEENS = ["ده", "یازده", "دوازده", "سیزده", "چهارده", "پانزده", "شانزده", "هفده", "هجده", "نوزده"];
  const TENS = ["", "ده", "بیست", "سی", "چهل", "پنجاه", "شصت", "هفتاد", "هشتاد", "نود"];
  const HUNDREDS = ["", "صد", "دویست", "سیصد", "چهارصد", "پانصد", "ششصد", "هفتصد", "هشتصد", "نهصد"];
  const SCALES = ["", "هزار", "میلیون", "میلیارد"];

  function toAsciiDigits(s) {
    return s.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
            .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  }

  function threeDigits(num) {
    const h = Math.floor(num / 100), r = num % 100, parts = [];
    if (h) parts.push(HUNDREDS[h]);
    if (r >= 10 && r <= 19) parts.push(TEENS[r - 10]);
    else {
      const t = Math.floor(r / 10), o = r % 10;
      if (t) parts.push(TENS[t]);
      if (o) parts.push(ONES[o]);
    }
    return parts.join(" و ");
  }

  function digitsOneByOne(raw) {
    return raw.split("").map((ch) => ONES[+ch] || "صفر").join(" ");
  }

  function intToPersian(n) {
    if (n === 0) return "صفر";
    if (n < 0) return "منفی " + intToPersian(-n);
    if (n >= 1e12) return digitsOneByOne(String(n));
    const parts = [];
    let rem = n, idx = 0;
    while (rem > 0) {
      const chunk = rem % 1000;
      if (chunk) {
        const label = SCALES[idx];
        if (!label) parts.push(threeDigits(chunk));
        else if (chunk === 1 && idx === 1) parts.push("هزار");
        else parts.push(threeDigits(chunk) + " " + label);
      }
      rem = Math.floor(rem / 1000);
      idx++;
    }
    return parts.reverse().join(" و ");
  }

  function numStr(raw) {
    return raw.length <= 12 ? intToPersian(parseInt(raw, 10)) : digitsOneByOne(raw);
  }

  function convertNumbers(text) {
    let s = toAsciiDigits(text);
    // Thousands separators: 1,250,000 / 1٬250٬000 -> 1250000
    s = s.replace(/(?<!\d)\d{1,3}(?:[,٬]\d{3})+(?!\d)/g, (m) => m.replace(/[,٬]/g, ""));
    s = s.replace(/(?<!\d)(\d{1,2}):(\d{2})(?!\d)/g, (m, h, mi) => {
      const H = +h, M = +mi;
      if (H > 24 || M > 59) return m;
      return M === 0 ? intToPersian(H) : `${intToPersian(H)} و ${intToPersian(M)} دقیقه`;
    });
    s = s.replace(/(\d+(?:[./٫]\d+)?)\s*[%٪]/g, (m, num) => {
      const [a, b] = num.replace(/[٫/]/g, ".").split(".");
      const w = b !== undefined ? `${numStr(a || "0")} ممیز ${numStr(b)}` : numStr(a || "0");
      return w + " درصد";
    });
    // Persian dates like 1403/05/12
    s = s.replace(/(?<!\d)(\d{2,4})\/(\d{1,2})\/(\d{1,2})(?!\d)/g,
      (m, y, mo, d) => `${numStr(d)} ${numStr(mo)} ${numStr(y)}`);
    s = s.replace(/(?<!\d)(\d+)[.٫](\d+)(?!\d)/g, (m, a, b) => `${numStr(a)} ممیز ${numStr(b)}`);
    s = s.replace(/(?<![\w.])-\s*(\d+)(?!\d)/g, (m, a) => "منفی " + numStr(a));
    s = s.replace(/(?<![A-Za-z0-9_])\d+(?![A-Za-z0-9_])/g, (m) => numStr(m));
    return s;
  }

  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  function applyDictionary(text, dict) {
    let s = text;
    const keys = Object.keys(dict || {}).filter((k) => k && k.trim()).sort((a, b) => b.length - a.length);
    for (const k of keys) {
      const wordLike = /^[\p{L}\p{N}\-]+$/u.test(k);
      const re = wordLike
        ? new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(k)}(?![\\p{L}\\p{N}_])`, "giu")
        : new RegExp(escapeRe(k), "giu");
      s = s.replace(re, dict[k]);
    }
    return s;
  }

  function normalize(text, opts = {}) {
    const { convertNumbers: cn = true, convertEnglish = true, dictionary = null } = opts;
    if (!text || !text.trim()) return "";
    let s = text.normalize("NFC");
    // URLs and e-mails are unreadable noise for a Persian voice.
    s = s.replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, " ");
    s = s.replace(/\S+@\S+\.\S+/g, " ");
    // Footnote / citation marks like [1], [۱۲]
    s = s.replace(/\[\s*[\d۰-۹]+\s*\]/g, "");
    if (dictionary) s = applyDictionary(s, dictionary);
    if (convertEnglish) {
      s = s.replace(/\b[A-Za-z][A-Za-z0-9\-]*\b/g, (m) => ENGLISH_WORDS[m.toLowerCase()] || m);
    }
    if (cn) s = convertNumbers(s);
    let out = "";
    for (const ch of s) {
      if (DROP_CHARS.has(ch)) continue;
      out += ch in CHAR_MAP ? CHAR_MAP[ch] : ch;
    }
    out = out.replace(/[ً-ٍْ-ٰٟ]/g, "");
    out = out.replace(/\.{3,}/g, "…");
    out = out.replace(/-{2,}|\s-\s/g, "—");
    out = out.replace(/‌+/g, "‌").replace(/\s+‌|‌\s+/g, " ");
    return out.replace(/\s+/g, " ").trim();
  }

  function chunkWords(text, maxWords) {
    const words = text.split(/\s+/).filter(Boolean), out = [];
    for (let i = 0; i < words.length; i += maxWords) out.push(words.slice(i, i + maxWords).join(" "));
    return out;
  }

  // Split into speakable units of at most maxChars. When firstMaxChars is set, the very
  // first unit is split more aggressively (at a clause boundary) so playback starts fast.
  function splitSentences(text, maxChars = 180, firstMaxChars = 0) {
    // Paragraph breaks also end a sentence (headings, list items without a period).
    const paras = text.split(/\n\s*\n|\r?\n(?=\s*[-•*\d۰-۹])/);
    const out = [];
    for (const para of paras) {
      const cleaned = para.replace(/[\s﻿]+/g, " ").trim();
      if (!cleaned) continue;
      const raw = cleaned.split(/(?<=[.!؟?…]["')\]»]?)\s+/);
      for (const part of raw) {
        const t = part.trim();
        if (!/[\p{L}\p{N}]/u.test(t)) continue;
        if (t.length <= maxChars) { out.push(t); continue; }
        const clauses = t.split(/(?<=[،,؛;:—])\s+/).map((c) => c.trim()).filter(Boolean);
        for (const c of clauses) {
          if (c.length <= maxChars) out.push(c);
          else out.push(...chunkWords(c, 18));
        }
      }
    }
    if (firstMaxChars && out.length && out[0].length > firstMaxChars) {
      const first = out[0];
      const clauses = first.split(/(?<=[،,؛;:—])\s+/).filter(Boolean);
      if (clauses.length > 1 && clauses[0].length >= 12) {
        out.splice(0, 1, clauses[0], clauses.slice(1).join(" "));
      }
    }
    return out.filter((s) => /[\p{L}\p{N}]/u.test(s));
  }

  // Things that should be neither spoken nor shown: emoji (also as :shortcodes: like Telegram Web
  // copies them), symbol bullets, @handles, URLs, e-mails. Line breaks are kept (paragraph splitting).
  const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}︎️⃣‍]|[←-⇿─-◿☀-➿⬀-⯿]/gu;
  function stripNoise(text) {
    if (!text) return "";
    return text
      .replace(/:[a-z0-9][a-z0-9_+\-]{1,40}:/gi, " ")
      .replace(EMOJI_RE, " ")
      .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, " ")
      .replace(/[^\s@]+@[^\s@]+\.[A-Za-z]{2,}/g, " ")
      .replace(/(^|[\s(])@[A-Za-z0-9_]{2,}/g, "$1")
      .replace(/#(?=[\p{L}\p{N}_])/gu, "")
      .replace(/[ \t ]+/g, " ")
      .replace(/ *\n */g, "\n");
  }

  function hasPersian(text) {
    return /[؀-ۿ]/.test(text || "");
  }

  const api = { normalize, stripNoise, splitSentences, convertNumbers, intToPersian, applyDictionary, hasPersian, toAsciiDigits };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AvaText = api;
})(typeof self !== "undefined" ? self : this);
