// YouTube caption parsing (json3 / srv3 / legacy XML) and grouping of short cues into speakable segments.
// Classic script for the content script (self.AvaCaptions) and CommonJS for Node tests.
(function (root) {
  "use strict";

  const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: " " };
  const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? m;
  });

  // Sound annotations and music notes are not speech.
  const clean = (t) => t.replace(/\[[^\]]{0,40}\]|♪+|♫+/g, " ").replace(/\s+/g, " ").trim();

  function parseJson3(body) {
    const data = JSON.parse(body);
    const cues = [];
    for (const ev of data.events || []) {
      if (!ev.segs) continue;
      const text = clean(ev.segs.map((s) => s.utf8 || "").join("").replace(/\n/g, " "));
      if (!text) continue;
      const start = ev.tStartMs || 0;
      cues.push({ start, end: start + (ev.dDurationMs || 0), text });
    }
    return cues;
  }

  function parseXml(body) {
    const cues = [];
    // srv3: <p t="1230" d="2000">text <s>..</s></p>
    for (const m of body.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/g)) {
      const t = /\bt="(\d+)"/.exec(m[1]), d = /\bd="(\d+)"/.exec(m[1]);
      const text = clean(decode(m[2].replace(/<[^>]+>/g, "")));
      if (t && text) cues.push({ start: +t[1], end: +t[1] + (d ? +d[1] : 0), text });
    }
    if (cues.length) return cues;
    // legacy: <text start="1.23" dur="2.0">text</text>
    for (const m of body.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
      const s = /\bstart="([\d.]+)"/.exec(m[1]), d = /\bdur="([\d.]+)"/.exec(m[1]);
      const text = clean(decode(decode(m[2].replace(/<[^>]+>/g, ""))));
      if (s && text) cues.push({ start: Math.round(+s[1] * 1000), end: Math.round((+s[1] + (d ? +d[1] : 0)) * 1000), text });
    }
    return cues;
  }

  function parse(body) {
    const b = (body || "").trim();
    if (!b) return [];
    let cues = b[0] === "{" ? parseJson3(b) : parseXml(b);
    cues.sort((a, b) => a.start - b.start);
    // Drop repeats (rolling auto-captions repeat lines) and fix overlaps.
    const out = [];
    for (const c of cues) {
      const prev = out[out.length - 1];
      if (prev && prev.text === c.text) { prev.end = Math.max(prev.end, c.end); continue; }
      if (prev && prev.end > c.start) prev.end = c.start;
      out.push({ ...c });
    }
    for (const c of out) if (c.end <= c.start) c.end = c.start + 1500;
    return out;
  }

  // Merge short consecutive cues into segments that read as a phrase/sentence. A segment ends at
  // sentence punctuation, at a pause in the speech, or when it gets long.
  function segment(cues, { maxMs = 7000, maxGapMs = 700, maxChars = 160 } = {}) {
    const segs = [];
    let cur = null;
    for (const c of cues) {
      const canJoin = cur &&
        c.start - cur.end <= maxGapMs &&
        c.end - cur.start <= maxMs &&
        cur.text.length + c.text.length < maxChars &&
        !/[.!؟?…]["»)]?$/.test(cur.text);
      if (canJoin) { cur.text += " " + c.text; cur.end = c.end; }
      else { cur = { start: c.start, end: c.end, text: c.text }; segs.push(cur); }
    }
    return segs.map((s, i) => ({ ...s, id: i }));
  }

  // Speed needed so `audioMs` of speech fits before `slotMs`, within [1, maxRate].
  function fitRate(audioMs, slotMs, maxRate = 1.6) {
    if (!(slotMs > 0) || audioMs <= slotMs) return 1;
    return Math.min(maxRate, audioMs / slotMs);
  }

  // ---- word-level timeline -> full sentences (translated afterwards, so the translator sees whole sentences)

  // Words with their start time. Auto-generated json3 carries per-word offsets (tOffsetMs); for
  // cue-level captions the cue's time span is shared out over its words by character length.
  function parseWords(body) {
    const b = (body || "").trim();
    if (!b) return [];
    const words = [];
    const spread = (start, end, text) => {
      const ws = clean(text).split(" ").filter(Boolean);
      const total = ws.reduce((n, w) => n + w.length + 1, 0) || 1;
      let acc = 0;
      ws.forEach((w, i) => {
        const t = Math.round(start + ((end - start) * acc) / total);
        acc += w.length + 1;
        // estimated words "last" until the next word of the cue (or the cue end): no fake pauses inside a cue
        words.push({ t, w, until: i < ws.length - 1 ? Math.round(start + ((end - start) * acc) / total) : end });
      });
    };
    if (b[0] === "{") {
      for (const ev of JSON.parse(b).events || []) {
        if (!ev.segs || ev.aAppend) continue;
        const start = ev.tStartMs || 0;
        const timed = ev.segs.length > 1 && ev.segs.some((s) => s.tOffsetMs != null);
        if (timed) {
          for (const s of ev.segs) {
            const w = clean((s.utf8 || "").replace(/\n/g, " "));
            if (w) for (const part of w.split(" ")) words.push({ t: start + (s.tOffsetMs || 0), w: part });
          }
        } else {
          spread(start, start + (ev.dDurationMs || 0), ev.segs.map((s) => s.utf8 || "").join("").replace(/\n/g, " "));
        }
      }
    } else {
      for (const c of parse(b)) spread(c.start, c.end, c.text);
    }
    words.sort((a, b) => a.t - b.t);
    // manual captions sometimes repeat a line across cues: drop immediate duplicates of whole runs
    return words.filter((w, i) => !(i && words[i - 1].w === w.w && w.t - words[i - 1].t < 50));
  }

  // Group words into sentences: end at sentence punctuation, at a pause, or when too long.
  function toSentences(words, { gapMs = 900, maxWords = 28, maxMs = 10000, tailMs = 450 } = {}) {
    const out = [];
    let cur = [];
    const flush = (nextT) => {
      if (!cur.length) return;
      const last = cur[cur.length - 1];
      out.push({ start: cur[0].t, end: Math.min(nextT ?? Infinity, last.t + tailMs + 60 * last.w.length), text: cur.map((x) => x.w).join(" ") });
      cur = [];
    };
    for (let i = 0; i < words.length; i++) {
      const w = words[i], next = words[i + 1];
      cur.push(w);
      const ends = /[.!?؟…]["'”»)]?$/.test(w.w);
      const pause = next && next.t - (w.until ?? w.t) > gapMs;
      const long = cur.length >= maxWords || (next && next.t - cur[0].t > maxMs);
      if (!next || ends || pause || long) flush(next && next.t);
    }
    return out.map((s, id) => ({ ...s, id }));
  }

  const api = { parse, segment, fitRate, parseWords, toSentences };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AvaCaptions = api;
})(typeof self !== "undefined" ? self : this);
