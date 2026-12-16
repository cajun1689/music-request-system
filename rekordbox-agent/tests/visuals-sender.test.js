const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');
const { LightingController } = require('../dist/main/lighting-controller');
const { decodeOSCString } = require('../dist/main/lighting-protocol');
const { encodeVisualDJ, validVisualAddress, VisualsSender } = require('../dist/main/visuals-sender');

const network = { name: 'en0', address: '10.61.1.72', broadcast: '10.61.1.255', netmask: '255.255.255.0' };
const lease = { network, consoleAddress: '10.61.1.241', generation: 1, track: 0, bpm: null };
const pc = '10.61.1.99';
const knobs = { fx: 1, depth: 85, effect: 42, low: 25, cross: 63, mid: 64, high: 88 };

test('the OSC v2 wire contract exposes EQ and anonymous counters only', () => {
  const packet = encodeVisualDJ('fixture', 1, 4, 128.25, { ...knobs, title: 'PRIVATE TITLE', artist: 'PRIVATE ARTIST' });
  assert.equal(decodeOSCString(packet, '/fnm/dj'), 'v2|fixture|1|4|128.25|1|85|42|25|63|64|88');
  assert.equal(packet.includes('PRIVATE'), false);
  assert.equal(packet.length % 4, 0);
  for (const bpm of [0, null, -1, NaN, Infinity, 226]) {
    assert.equal(decodeOSCString(encodeVisualDJ('ok', 8, 0, bpm, knobs), '/fnm/dj').split('|')[4], '0');
  }
  for (const patch of [{ low: 128 }, { mid: -2 }, { high: 1.1 }, { depth: NaN }, { fx: 2 }]) {
    assert.throws(() => encodeVisualDJ('id', 1, 0, 0, { ...knobs, ...patch }));
  }
  assert.throws(() => encodeVisualDJ('id|malformed', 1, 0, 0, knobs));
  assert.throws(() => encodeVisualDJ('id', 0, 0, 0, knobs));
});

test('only a distinct private unicast destination on the selected subnet is allowed', () => {
  assert.ok(validVisualAddress(pc, lease));
  for (const address of [network.address, network.broadcast, lease.consoleAddress, '10.61.1.0',
    '10.61.2.5', '192.168.5.1', '127.0.0.1', '8.8.8.8', '224.1.2.3', '0.0.0.0', '10.61.1.2:9160', 'localhost']) {
    assert.equal(validVisualAddress(address, lease), false, address);
  }
  const small = { ...lease, network: { ...network, netmask: '255.255.255.192' }, consoleAddress: '10.61.1.85' };
  assert.ok(validVisualAddress(pc, small));
  for (const address of ['10.61.1.64', '10.61.1.127', '10.61.1.128']) assert.ok(!validVisualAddress(address, small));
});

function fixture(t) {
  const f = { clock: 0, lease, sockets: [], frames: [], statuses: [] };
  const sender = new VisualsSender({
    lease: () => f.lease,
    now: () => f.clock,
    onStatus: status => f.statuses.push(status),
    socketFactory: () => {
      const socket = new EventEmitter();
      socket.bind = (port, addr, ready) => { socket.bound = [port, addr]; ready(); };
      socket.close = () => { socket.closed = true; };
      socket.send = (packet, port, address, done) => {
        f.frames.push({ values: decodeOSCString(packet, '/fnm/dj').split('|'), port, address });
        done(null);
      };
      f.sockets.push(socket);
      return socket;
    },
  });
  t.after(() => sender.stop());
  f.sender = sender;
  f.step = time => { f.clock = time; sender.pump(); };
  return f;
}

test('off by default, explicit address, heartbeat, coalesced EQ, repeat counters, stop', t => {
  const f = fixture(t);
  f.sender.onA9(knobs);
  f.step(0);
  assert.equal(f.sender.getStatus().state, 'off');
  f.lease = null;
  assert.throws(() => f.sender.start(pc), /control/);
  f.lease = lease;
  assert.throws(() => f.sender.start(network.address), /address/);
  assert.equal(f.sockets.length, 0);
  f.sender.start(pc);
  assert.throws(() => f.sender.start(pc), /off/);
  assert.deepEqual(f.sockets[0].bound, [0, network.address]);
  assert.equal(f.frames[0].address, pc);
  assert.equal(f.frames[0].port, 9160);
  assert.deepEqual(f.frames[0].values.slice(2), ['1', '0', '0', '0', '0', '-1', '-1', '-1', '-1', '-1']);
  f.step(999);
  assert.equal(f.frames.length, 1);
  f.step(1000);
  assert.equal(f.frames[1].values[2], '2');
  for (let i = 0; i < 100; i++) f.sender.onA9({ ...knobs, mid: i });
  f.step(1049);
  assert.equal(f.frames.length, 2);
  f.lease = { ...lease, track: 7, bpm: 123.45678 };
  f.step(1050);
  assert.deepEqual(f.frames[2].values.slice(2).map(Number), [3, 7, 123.457, 1, 85, 42, 25, 63, 99, 88]);
  assert.deepEqual(f.sender.getStatus().eq, [25, 99, 88]);
  f.step(2050);
  assert.equal(f.frames[3].values[3], '7');
  f.sender.stop();
  f.step(4050);
  assert.equal(f.frames.length, 4);
  assert.ok(f.sockets[0].closed);
  assert.equal(f.sender.interval, null);
});

test('loss of ownership stops output, handoff creates a neutral session, network changes disarm', t => {
  const f = fixture(t);
  f.sender.start(pc);
  f.sender.onA9(knobs);
  f.step(50);
  f.lease = null;
  f.step(100);
  assert.equal(f.sender.getStatus().state, 'waiting');
  assert.ok(f.sockets[0].closed);
  f.step(2000);
  assert.equal(f.frames.length, 2);
  f.lease = { ...lease, generation: 2 };
  f.step(3000);
  assert.notEqual(f.frames[2].values[1], f.frames[0].values[1]);
  assert.deepEqual(f.frames[2].values.slice(2).map(Number), [1, 0, 0, 0, 0, -1, -1, -1, -1, -1]);
  f.sockets[0].emit('error', new Error('old socket'));
  assert.equal(f.sender.getStatus().state, 'sending');
  f.lease = { ...lease, network: { ...network, address: '10.61.1.71' } };
  f.step(4000);
  assert.equal(f.frames.length, 3);
  assert.equal(f.sender.getStatus().state, 'error');
  assert.equal(f.sender.interval, null);
});

test('socket faults are isolated and cannot continue sending', t => {
  const f = fixture(t);
  f.sender.start(pc);
  f.sockets[0].emit('error', new Error('bind failed'));
  assert.equal(f.sender.getStatus().state, 'error');
  assert.equal(f.sender.interval, null);
  assert.ok(f.sockets[0].closed);
  f.step(2000);
  assert.equal(f.frames.length, 1);
});

test('real lighting controller only exposes confirmed track counts while a current lease exists', async () => {
  const c = new LightingController({ connectors: { start: async () => {}, stop: async () => {} }, onStatus() {} });
  c.network = network;
  c.current = { ...c.getStatus(), enabled: true, state: 'searching', address: lease.consoleAddress };
  let owner = c.ownerId, opening = false;
  c.request = async op => ({ result: op === 'claim' ? 'claimed' : op, owner, leaseSeconds: 12, opening });
  assert.equal(c.getVisualLease(), null);
  await c.tick();
  assert.equal(c.getVisualLease().track, 0);
  c.musicStatus({ bpm: 132, lastTrack: 'loaded metadata' });
  assert.equal(c.getVisualLease().bpm, 132);
  assert.equal(c.getVisualLease().track, 0);
  opening = true;
  c.track('cdj', 'Intro', 'private-title');
  await Promise.resolve();
  assert.equal(c.getVisualLease().track, 0);
  opening = false;
  await c.tick();
  c.lastTrackAt = -Infinity;
  c.track('serato', 'Played', 'record-2');
  await Promise.resolve();
  assert.equal(c.getVisualLease().track, 1);
  c.track('serato', 'Played', 'record-2');
  await Promise.resolve();
  assert.equal(c.getVisualLease().track, 1);
  c.visualLeaseUntil = Date.now() - 1;
  assert.equal(c.getVisualLease(), null);
  await c.tick();
  assert.equal(c.getVisualLease().track, 0);
  owner = 'b'.repeat(32);
  await c.tick();
  assert.equal(c.getVisualLease(), null);
  await c.disable();
  assert.equal(c.getVisualLease(), null);
});

test('visuals UI requires a typed destination and ready owner, can stop during standby', async () => {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { style: {}, value: '', addEventListener(event, callback) { this[event] = callback; } });
    return nodes.get(id);
  };
  let onLighting, onVisuals, sent = 0;
  const off = { state: 'off', address: '', detail: '' };
  const bridge = {
    onLightingStatus(fn) { onLighting = fn; }, onVisualsStatus(fn) { onVisuals = fn; },
    getLightingStatus: async () => ({ enabled: false, state: 'off' }), getVisualsStatus: async () => off,
    startVisuals: async address => { sent++; return { address, state: 'sending', detail: 'Sending', eq: [25, 20, 88] }; },
    stopVisuals: async () => off,
  };
  vm.runInNewContext(fs.readFileSync('src/renderer/visuals.js', 'utf8'), { window: { bridge }, document: { getElementById: node } });
  await new Promise(resolve => setImmediate(resolve));
  const toggle = node('visuals-toggle'), input = node('visuals-address');
  assert.equal(toggle.disabled, true);
  onLighting({ enabled: true, state: 'ready' });
  assert.equal(toggle.disabled, true);
  input.value = pc; input.input();
  assert.equal(toggle.disabled, false);
  assert.equal(sent, 0);
  await toggle.click();
  assert.equal(sent, 1);
  assert.equal(input.disabled, true);
  assert.match(node('visuals-eq').textContent, /Low 25.*Mid 20.*High 88/);
  onLighting({ enabled: true, state: 'standby' });
  onVisuals({ state: 'waiting', address: pc, detail: 'Paused' });
  assert.equal(toggle.disabled, false);
  assert.equal(node('visuals-eq').style.display, 'none');
  await toggle.click();
  assert.equal(input.disabled, false);
  assert.equal(toggle.disabled, true);
});

test('A9 MIDI to visual datagram uses the production encoder over UDP loopback', { timeout: 3000 }, async t => {
  const { createSocket } = require('node:dgram');
  const { once } = require('node:events');
  const { A9Input } = require('../dist/main/a9-controls');
  const listener = createSocket('udp4');
  listener.bind(0, '127.0.0.1');
  try { await once(listener, 'listening'); }
  catch (e) {
    try { listener.close(); } catch {}
    if (['EPERM', 'EACCES'].includes(e.code)) return t.skip('Host policy blocks UDP loopback bind');
    throw e;
  }
  t.after(() => listener.close());
  // Keep the production address checks. Only our injected transport maps
  // the test endpoints to loopback and a free local port.
  const sender = new VisualsSender({
    lease: () => lease, onStatus() {},
    socketFactory: () => {
      const local = createSocket('udp4');
      return {
        on: (...args) => local.on(...args),
        bind: (port, _host, ready) => local.bind(port, '127.0.0.1', ready),
        send: (packet, _port, _host, done) => local.send(packet, listener.address().port, '127.0.0.1', done),
        close: () => local.close(),
      };
    },
  });
  t.after(() => sender.stop());
  sender.start(pc);
  const a9 = new A9Input(state => sender.onA9(state));
  a9.receive([[0xb0, 9, 17], [0xb0, 8, 67], [0xb0, 7, 100]], { channels: [2], a9Fresh: true });
  const [packet] = await once(listener, 'message');
  const wire = decodeOSCString(packet, '/fnm/dj').split('|');
  assert.equal(wire[0], 'v2');
  assert.match(wire[1], /^[a-z0-9]{24}$/);
  assert.deepEqual(wire.slice(8), ['17', '-1', '67', '100']);
  a9.reset();
  const [neutral] = await once(listener, 'message');
  assert.deepEqual(decodeOSCString(neutral, '/fnm/dj').split('|').slice(8), ['-1', '-1', '-1', '-1']);
});

test('an on-air channel 2 EQ change and USB unplug reach OSC through the in-memory transport', t => {
  const { A9Input } = require('../dist/main/a9-controls');
  const f = fixture(t);
  f.sender.start(pc);
  const a9 = new A9Input(state => f.sender.onA9(state));
  a9.receive([[0xb0, 9, 17], [0xb0, 8, 67], [0xb0, 7, 100]], { channels: [2], a9Fresh: true });
  f.step(50);
  assert.deepEqual(f.frames.at(-1).values.slice(8), ['17', '-1', '67', '100']);
  a9.reset();
  f.step(100);
  assert.deepEqual(f.frames.at(-1).values.slice(8), ['-1', '-1', '-1', '-1']);
});

test('Windows receiver decodes the Mac wire format and rejects replayed packets', t => {
  // Base64 only transports fixture bytes across process boundaries. The receiver
  // parses the real OSC bytes. No listener, venue addresses or settings changes.
  const { spawnSync } = require('node:child_process');
  const neutral = { fx: 0, depth: 0, effect: -1, low: -1, mid: -1, high: -1, cross: -1 };
  const bytes = [[1, 0, null, neutral], [2, 1, 126.123, knobs], [3, 1, 126.122, neutral]]
    .map(fields => encodeVisualDJ('BridgeQA', ...fields).toString('base64'));
  const script = `
    $ErrorActionPreference = 'Stop'
    $files = @('Setup.cs', 'Inputs.cs', 'Osc.cs') | ForEach-Object { (Resolve-Path "visuals/windows/$_").Path }
    Add-Type -Path $files
    $cfg = [Gaslight.Setup]::Load((Resolve-Path 'visuals/windows').Path)
    $null = $cfg.DJs.Add('10.61.1.72')
    $r = [Gaslight.Inputs]::new($cfg)
    $q = 0
    foreach ($b in ($env:VISUALS_TEST_DATA -split ',')) {
      $packet = [Convert]::FromBase64String($b)
      $path = $null
      $arg = $null
      if (![Gaslight.Osc]::TryDecode($packet, [ref]$path, [ref]$arg)) { throw 'Decode failure' }
      if (!$r.Input('10.61.1.72', $path, $arg, $q * 1000)) { throw 'Parser rejection' }
      if ($r.Input('10.61.1.72', $path, $arg, $q * 1000 + 1)) { throw 'Unexpected replay' }
      $q++
      if ($r.DJ.Sequence -ne $q) { throw 'Bad sequence' }
      if ($q -eq 2 -and (($r.EQ -join ',') -ne '25,64,88' -or !$r.ChangedTrack -or $r.BPM -ne 126.123 -or $r.Cross -ne 63)) { throw 'Bad mixture' }
      if ($q -eq 3 -and (($r.EQ -join ',') -ne '-1,-1,-1' -or $r.FX -ne 0)) { throw 'Controls stuck on disconnect' }
    }
    if ($q -ne 3) { throw 'Expected all three fixtures' }
  `;
  const result = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', timeout: 15000, env: { ...process.env, VISUALS_TEST_DATA: bytes.join(',') },
  });
  if (result.error?.code === 'ENOENT') return t.skip('PowerShell 7 is required to test both ends');
  assert.equal(result.status, 0, result.stderr || String(result.error));
});
