// Run: node --test chrome-extension/tests/yt-captions.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../yt-captions.js");

test("json3 with rolling auto-captions: repeats dropped, newlines removed, overlaps fixed", () => {
  const body = JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 4000, segs: [{ utf8: "سلام به همه" }] },
    { tStartMs: 1500, dDurationMs: 100, aAppend: 1, segs: [{ utf8: "\n" }] },
    { tStartMs: 1600, dDurationMs: 3000, segs: [{ utf8: "سلام به همه" }] },
    { tStartMs: 2000, dDurationMs: 3000, segs: [{ utf8: "امروز " }, { utf8: "درباره\nهوش مصنوعی" }] },
    { tStartMs: 5000, dDurationMs: 2000, segs: [{ utf8: "[موسیقی]" }] },
  ] });
  assert.deepEqual(C.parse(body), [
    { start: 0, end: 2000, text: "سلام به همه" },
    { start: 2000, end: 5000, text: "امروز درباره هوش مصنوعی" },
  ]);
});

test("srv3 and legacy XML with entities", () => {
  assert.deepEqual(C.parse('<timedtext><body><p t="1000" d="2000">نان &amp; <s>پنیر</s></p></body></timedtext>'),
    [{ start: 1000, end: 3000, text: "نان & پنیر" }]);
  assert.deepEqual(C.parse('<transcript><text start="1.5" dur="2">it&amp;#39;s ok</text></transcript>'),
    [{ start: 1500, end: 3500, text: "it's ok" }]);
});

test("segment merges fragments until punctuation, pause or length limit", () => {
  const cues = [
    { start: 0, end: 1000, text: "امروز" }, { start: 1000, end: 2000, text: "هوا خوب است." },
    { start: 2100, end: 3000, text: "بعد" }, { start: 4500, end: 5000, text: "از یک مکث" },
  ];
  const segs = C.segment(cues);
  assert.deepEqual(segs.map((s) => s.text), ["امروز هوا خوب است.", "بعد", "از یک مکث"]);
  assert.deepEqual(segs.map((s) => [s.start, s.end]), [[0, 2000], [2100, 3000], [4500, 5000]]);
});

test("fitRate speeds up only when needed and is capped", () => {
  assert.equal(C.fitRate(2000, 3000), 1);
  assert.equal(C.fitRate(3000, 2000), 1.5);
  assert.equal(C.fitRate(9000, 2000), 1.6);
});

test("parseWords: auto-generated json3 word offsets; toSentences splits on punctuation and pauses", () => {
  const body = JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 3000, wWinId: 1, segs: [{ utf8: "Do" }, { utf8: " you", tOffsetMs: 200 }, { utf8: " still", tOffsetMs: 400 }, { utf8: " need", tOffsetMs: 700 }] },
    { tStartMs: 1200, dDurationMs: 100, aAppend: 1, wWinId: 1, segs: [{ utf8: "\n" }] },
    { tStartMs: 1200, dDurationMs: 3000, wWinId: 1, segs: [{ utf8: "to" }, { utf8: " code?", tOffsetMs: 300 }] },
    { tStartMs: 1900, dDurationMs: 3000, wWinId: 1, segs: [{ utf8: "Yes" }, { utf8: " [Music]", tOffsetMs: 200 }] },
    { tStartMs: 4000, dDurationMs: 2000, wWinId: 1, segs: [{ utf8: "after" }, { utf8: " a", tOffsetMs: 150 }, { utf8: " pause", tOffsetMs: 300 }] },
  ] });
  const words = C.parseWords(body);
  assert.deepEqual(words.map((w) => w.w), ["Do", "you", "still", "need", "to", "code?", "Yes", "after", "a", "pause"]);
  assert.deepEqual(words.slice(0, 4).map((w) => w.t), [0, 200, 400, 700]);
  const s = C.toSentences(words);
  assert.deepEqual(s.map((x) => x.text), ["Do you still need to code?", "Yes", "after a pause"]);
  assert.equal(s[0].start, 0);
  assert.ok(s[0].end <= s[1].start);
});

test("parseWords: cue-level captions spread over the cue; sentences cross cue borders", () => {
  const body = '<timedtext><body><p t="0" d="2000">Hello everyone, today</p><p t="2000" d="2000">we talk about AI. Next</p><p t="4000" d="1000">topic.</p></body></timedtext>';
  const s = C.toSentences(C.parseWords(body));
  assert.deepEqual(s.map((x) => x.text), ["Hello everyone, today we talk about AI.", "Next topic."]);
  assert.ok(s[1].start > 3000 && s[1].start < 4000, String(s[1].start));
});
