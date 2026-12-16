const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { A9Input } = require('../dist/main/a9-controls');
const { LightingConnectors } = require('../dist/main/lighting-connectors');
const { LightingDJState } = require('../dist/main/lighting-djlink');

const air = (...channels) => ({ a9Fresh: true, channels });
const cc = (key, value) => [0xbf, key, value];
const target = (n) => [0x9f, n, 127];
const idle = { fx: 0, depth: 0, effect: -1, low: -1, mid: -1, high: -1, cross: -1 };
const left = [cc(7, 20), cc(8, 40), cc(9, 60)];
const right = [cc(14, 100), cc(15, 80), cc(21, 0)];
const leftValues = { ...idle, high: 20, mid: 40, low: 60 };
const rightValues = { ...idle, high: 100, mid: 80, low: 0 };
function input() {
  const sent = [];
  const a9 = new A9Input(snapshot => sent.push(snapshot));
  return { a9, sent, last: () => sent.at(-1) };
}

test('A9 receiving HIGH/MID/LOW tracks the on-air channel, never headphone cue changes', () => {
  const { a9, sent, last } = input();
  a9.receive(right, air(2)); // quiet deck
  assert.equal(sent.length, 0);
  a9.receive(left, air(2));
  assert.deepEqual(last(), leftValues);
  a9.receive([[0x90, 18, 127], [0x90, 12, 127], cc(0x11, 127), ...right], air(2));
  assert.equal(sent.length, 1);
  a9.refresh(air(3));
  assert.deepEqual(last(), rightValues);
  a9.refresh(air(1, 4));
  assert.deepEqual(last(), idle);
});

test('A9 can resync unchanged controls after arming late, including a fresh on-air check', () => {
  const { a9, sent, last } = input();
  a9.receive(left, air(2));
  a9.refresh(air(2), true);
  assert.deepEqual(sent, [leftValues, leftValues]);
  a9.refresh({ channels: [2], a9Fresh: false }, true);
  assert.deepEqual(last(), idle);
});

test('A9 blends EQ with a level estimate and mutes zero faders during a transition', () => {
  const { a9, last } = input();
  const both = air(2, 3);
  a9.receive([...left, ...right], both);
  assert.deepEqual(last(), { ...idle, high: 60, mid: 60, low: 30 });
  a9.receive([cc(18, 30), cc(19, 90)], both);
  assert.deepEqual(last(), { ...idle, high: 80, mid: 70, low: 15 });
  a9.receive([cc(18, 0)], both);
  assert.deepEqual(last(), rightValues);
  a9.receive([cc(19, 0)], both);
  assert.deepEqual(last(), idle);
  a9.receive([cc(18, 127), cc(19, 127), cc(66, 0), cc(67, 127), cc(11, 0)], both);
  assert.deepEqual(last(), { ...leftValues, cross: 0 });
  a9.receive([cc(11, 127)], both);
  assert.deepEqual(last(), { ...rightValues, cross: 127 });
  a9.receive([cc(66, 64), cc(67, 64)], both); // Thru
  assert.deepEqual(last(), { ...idle, cross: 127, high: 60, mid: 60, low: 30 });
});

test('A9 uses center only for an unobserved knob in an otherwise known blend', () => {
  const { a9, last } = input();
  a9.receive([cc(8, 20), cc(14, 80)], air(2, 3));
  assert.deepEqual(last(), { ...idle, mid: 42, high: 72 });
  a9.refresh(air(3));
  assert.deepEqual(last(), { ...idle, high: 80 });
});

test('A9 Beat FX needs depth and an audible target, and releases on OFF, mic or closed decks', () => {
  const { a9, last } = input();
  a9.receive([cc(55, 127), cc(114, 127)], air(2));
  assert.deepEqual(last(), { ...idle, effect: 55 });
  a9.receive([cc(91, 80), target(3)], air(2));
  assert.deepEqual(last(), { ...idle, effect: 55, depth: 80 });
  a9.refresh(air(3));
  assert.deepEqual(last(), { ...idle, effect: 55, depth: 80, fx: 1 });
  a9.receive([target(8), cc(55, 0), cc(59, 127)], air(2));
  assert.deepEqual(last(), { ...idle, effect: 59, depth: 80, fx: 1 });
  for (const n of [1, 4, 5, 6, 7]) {
    a9.receive([target(n)], air(2, 3));
    assert.equal(last().fx, 0);
  }
  a9.receive([target(2)], air(2));
  assert.equal(last().fx, 1);
  a9.receive([cc(114, 0)], air(2));
  assert.equal(last().fx, 0);
});

test('Stale A9 reports remove EQ and FX, reset clears all buffered values', () => {
  const { a9, last } = input();
  const state = new LightingDJState();
  const packet = Buffer.alloc(45);
  packet.write('Qspt1WmJOL'); packet[10] = 3; packet.write('DJM-A9', 11); packet[37] = 1;
  state.updateChannels(packet, 0);
  a9.receive([...left, target(2), cc(91, 100), cc(114, 127)], state.snapshot(1000));
  assert.equal(last().fx, 1);
  a9.refresh(state.snapshot(3000));
  assert.deepEqual(last(), { ...idle, depth: 100 });
  a9.reset();
  a9.refresh(air(2));
  assert.deepEqual(last(), idle);
});

test('Only valid controller messages are accepted and unknown values cannot alter FX', () => {
  const { a9, sent } = input();
  for (const input of [null, false, {}, 'CC114', Array(129).fill(cc(8, 90)),
    [null, {}, [], [0x90, 9, 127], [0xb0, 9], [0xfb, 9, 127], [0x1bf, 8, 10],
      cc('9', 80), cc(9, -1), cc(9, 128), cc(8, 1.1), cc(31, 70), cc(0x72, 1),
      cc(0x6e, 99), cc(0x38, 127), [0x91, 9, 127], [0x91, 21, 127]]]) a9.receive(input, air(2, 3));
  assert.equal(sent.length, 0);
  assert.doesNotThrow(() => new A9Input(() => { throw Error('offline'); }).receive(left, air(2)));
});

test('A9 release on connector shutdown is idempotent and leaves no EQ or FX', async () => {
  const states = [];
  const c = new LightingConnectors({ onA9: s => states.push(s) });
  c.controls.receive([...left, cc(91, 100), cc(114, 127), target(8)], air(2));
  await c.stop(); await c.stop();
  assert.deepEqual(states, [{ ...leftValues, fx: 1, depth: 100 }, idle]);
});

test('Native self-test covers mixed clock, running status, note filtering and system common', {
  skip: process.platform !== 'darwin'
}, () => {
  const output = execFileSync('resources/lighting/DJLightingReceiver', ['--self-test'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), { type: 'test', passed: true });
});
