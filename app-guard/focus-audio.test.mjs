import test from 'node:test';
import assert from 'node:assert/strict';
import { focusLoop } from './ui-modules/focus-audio.mjs';

test('HUD sound loops have audible, bounded samples and reject unknown tracks', () => {
  const ctx = { createBuffer(count, size, rate) {
    const channels = Array.from({ length: count }, () => new Float32Array(size));
    return { channels, rate, getChannelData: i => channels[i] };
  } };
  assert.throws(() => focusLoop(ctx, 'unknown'), RangeError);
  for (const mode of ['piano', 'rain', 'sea', 'forest', 'lofi', 'beats']) {
    const { channels, rate } = focusLoop(ctx, mode);
    assert.equal(channels.length, mode === 'beats' ? 2 : 1);
    for (const [index, data] of channels.entries()) {
      let energy = 0, crossings = 0;
      for (let i = 0; i < data.length; i++) {
        if (!(Math.abs(data[i]) <= 1)) assert.fail(mode);
        energy += data[i] ** 2;
        if (data[i] > 0 && data[i-1] <= 0) crossings++;
      }
      assert.ok(energy / data.length > .0001, mode);
      if (mode === 'beats') assert.equal(crossings * rate / data.length, [200,240][index]);
    }
  }
});
