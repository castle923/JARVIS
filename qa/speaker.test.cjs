'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
function voice(base, rate = 16000, gain = .2) {
  return Float32Array.from({ length: rate }, (_, i) => {
    const t = i / rate;
    const envelope = Math.min(1, t * 12, (1 - t) * 12);
    return gain * envelope * (Math.sin(2 * Math.PI * base * t) +
      .42 * Math.sin(2 * Math.PI * base * 2 * t) + .24 * Math.sin(2 * Math.PI * base * 3 * t));
  });
}
test('local acoustic profiles reject silence and compare synthetic samples', async () => {
  const { profile, matches } = await import('../desktop/speaker.js');
  assert.throws(() => profile(new Float32Array(16000), 16000));
  assert.throws(() => profile(new Float32Array(100), 16000));
  const enrolled = profile(voice(145), 16000);
  assert.equal(enrolled.length, 13);
  assert(matches(enrolled, profile(voice(145, 48000, .12), 48000)));
  assert(!matches(enrolled, profile(voice(370), 16000)));
  assert(!matches(enrolled, [NaN]));
});
