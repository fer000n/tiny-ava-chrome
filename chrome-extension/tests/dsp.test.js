// Run: node --test chrome-extension/tests/dsp.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../dsp.js");

const SR = 24000;
const sine = (hz, sec) => Float32Array.from({ length: Math.round(SR * sec) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / SR));

// Frequency estimate from zero crossings in the middle of the signal.
function freq(x) {
  const a = Math.floor(x.length * 0.2), b = Math.floor(x.length * 0.8);
  let n = 0;
  for (let i = a + 1; i < b; i++) if (x[i - 1] < 0 && x[i] >= 0) n++;
  return n / ((b - a) / SR);
}

test("time stretch changes duration but keeps pitch", () => {
  const x = sine(220, 2);
  for (const rate of [0.75, 1.3, 2]) {
    const y = D.timeStretch(x, rate, SR);
    assert.ok(Math.abs(y.length - x.length / rate) < SR * 0.01, `len @${rate}`);
    assert.ok(Math.abs(freq(y) - 220) < 6, `freq @${rate}: ${freq(y)}`);
  }
});

test("pitch shift keeps duration and moves frequency", () => {
  const x = sine(220, 2);
  const y = D.adjust(x, 1, 12, SR); // one octave up
  assert.ok(Math.abs(y.length - x.length) < SR * 0.02, `len ${y.length}`);
  assert.ok(Math.abs(freq(y) - 440) < 10, `freq ${freq(y)}`);
});

test("speed 1 and pitch 0 is a no-op", () => {
  const x = sine(220, 0.5);
  assert.equal(D.adjust(x, 1, 0, SR), x);
});
