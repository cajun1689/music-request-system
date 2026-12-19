const test = require('node:test');
const assert = require('node:assert/strict');
const { LightingDJState } = require('../dist/main/lighting-djlink');

function state(player, number, id = 0) {
  const p = Buffer.alloc(212);
  p.write('Qspt1WmJOL'); p[10] = 10; p.write('CDJ-3000X', 11);
  p[33] = player; p[40] = player; p[41] = 2; p[42] = 1;
  p.writeUInt32BE(id, 44); p.writeUInt16BE(number, 0x32);
  p[123] = 3; p[137] = 64;
  return p;
}
function air(channels) {
  const p = Buffer.alloc(45);
  p.write('Qspt1WmJOL'); p[10] = 3; p.write('DJM-A9', 11);
  for (const n of channels) p[35 + n] = 1;
  return p;
}

function booth() {
  const s = new LightingDJState(), events = [];
  let t = 0;
  const left = state(1, 17, 430), right = state(2, 164);
  function run(ms, channels, a = left, b = right) {
    for (let end = t + ms; t < end; t += 100) {
      if (channels) s.updateChannels(air(channels), t);
      for (const p of [a, b]) if (p) {
        const event = s.updateDeck(p, t);
        if (event) events.push([t, event.player, event.identity]);
      }
    }
  }
  return { run, events, left, right };
}

test('native USB handoff with no library ID requires sustained play and the outgoing strip to close', () => {
  const { run, events, right } = booth();
  right[41] = 3;
  run(2000, [2]);
  run(4000, [2, 3]);
  run(500, [3]);
  assert.deepEqual(events, []);
  run(500, [3]);
  assert.deepEqual(events, [[6500, 2, 'media:2:3:1:164']]);
  right.writeUInt32BE(318, 44); // library ID becomes available after the fallback
  run(5000, [3]);
  run(3000, [2]);
  run(3000, [3]);
  assert.equal(events.length, 1);
  const next = state(1, 792);
  run(1000, [3], next);
  run(2000, [2], next);
  assert.equal(events.length, 1);
  run(100, [2], next);
  assert.deepEqual(events.at(-1), [21000, 1, 'media:1:2:1:792']);
});

test('a stable media number carries an intermittent ID over a real A9 handoff once', () => {
  const { run, events, right } = booth();
  run(2000, [2]);
  for (let n = 0; n < 30; n++) {
    right.writeUInt32BE(n % 2 ? 318 : 0, 44);
    run(100, [3]);
  }
  run(4000, [3]);
  assert.deepEqual(events, [[4000, 2, '2:2:1:318']]);
});

test('no change on startup, late ID, fader reopening or two decks sharing a track', () => {
  const { run, events, right } = booth();
  run(3000, [3]);
  right.writeUInt32BE(318, 44);
  run(3000, [3]);
  right.writeUInt32BE(0, 44);
  run(3000, [2]);
  // The identified left deck entered the mix normally.
  assert.deepEqual(events, [[8000, 1, '1:2:1:430']]);
  run(3000, [3]);
  run(3000, [2]);
  right[40] = 1; right.writeUInt16BE(17, 0x32);
  run(2000, [2]);
  run(4000, [3]);
  assert.equal(events.length, 1);
});

for (const [name, change] of Object.entries({
  'unknown 3000X slot 19/type 8': p => { p[41] = 19; p[42] = 8; p.writeUInt32BE(629, 44); },
  'computer source': p => { p[41] = 4; },
  'invalid source': p => { p[40] = 0; },
  'no track number': p => p.writeUInt16BE(0, 0x32),
  'sentinel track number': p => p.writeUInt16BE(65535, 0x32),
  'cue preview': p => { p[123] = 7; p[137] = 72; },
  'pause': p => { p[137] = 0; },
  'non-CDJ': p => p.write('MIDI', 11)
})) test('a fader alone cannot trigger a scene for ' + name, () => {
  const { run, events, right } = booth();
  change(right); run(3000, [2]); run(4000, [3]);
  assert.deepEqual(events, []);
});

test('missing status or a closed strip cancels the fallback even on the same track number', () => {
  for (const gap of ['A9', 'CDJ', 'mute', 'change', 'other strip']) {
    const { run, events, right, left } = booth();
    run(2000, [2]); run(1000, [3]);
    if (gap === 'A9') run(2000, null);
    if (gap === 'CDJ') run(1500, [3], left, null);
    if (gap === 'mute') run(100, []);
    if (gap === 'other strip') run(100, [1, 3]);
    if (gap === 'change') run(100, [3], left, state(2, 165));
    run(5000, [3], left, right);
    assert.deepEqual(events, [], gap);
  }
});

test('stale, silent and short baselines cannot produce a native mix', () => {
  for (const gap of ['A9', 'CDJ', 'reconnect', 'silent', 'short']) {
    const { run, events } = booth();
    if (gap !== 'short') run(2000, [2]);
    if (gap === 'A9') run(1800, null);
    if (gap === 'CDJ') run(1500, [2], null, null);
    if (gap === 'reconnect') { run(1500, [2], null); run(100, [2]); }
    if (gap === 'silent') run(500, []);
    if (gap === 'short') run(500, [2]);
    run(5000, [3]);
    assert.deepEqual(events, [], gap);
  }
});

test('a fader alone cannot re-trigger the baseline when decks arrive before mixer status', () => {
  const { run, left, events } = booth();
  left.writeUInt32BE(0, 44);
  run(500, null); run(2000, [2]); run(3000, [3]); run(3000, [2]); run(3000, [3]);
  assert.deepEqual(events, [[4500, 2, 'media:2:2:1:164']]);
});
