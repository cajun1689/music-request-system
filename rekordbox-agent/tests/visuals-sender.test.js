const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');
const { LightingController } = require('../dist/main/lighting-controller');
const { decodeOSCString } = require('../dist/main/lighting-protocol');
const { encodeVisualDJ, validVisualAddress, VisualsSender } = require('../dist/main/visuals-sender');

const network = { name: 'en0', address: '10.10.1.72', broadcast: '10.10.1.255', netmask: '255.255.255.0' };
const lease = { network, consoleAddress: '10.10.1.241', generation: 1, track: 0, bpm: null };
const pc = '10.10.1.99';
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
  for (const address of [network.address, network.broadcast, lease.consoleAddress, '10.10.1.0',
    '10.10.2.5', '192.168.5.1', '127.0.0.1', '8.8.8.8', '224.1.2.3', '0.0.0.0', '10.10.1.2:9160', 'localhost']) {
    assert.equal(validVisualAddress(address, lease), false, address);
  }
  const small = { ...lease, network: { ...network, netmask: '255.255.255.192' }, consoleAddress: '10.10.1.85' };
  assert.ok(validVisualAddress(pc, small));
  for (const address of ['10.10.1.64', '10.10.1.127', '10.10.1.128']) assert.ok(!validVisualAddress(address, small));
});

function fixture(t, lookup) {
  const f = { clock: 0, lease, sockets: [], frames: [], statuses: [] };
  const sender = new VisualsSender({
    lookup,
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

test('Track count sent follows completed DJ frames, never queued, failed or older sends', t => {
  const f = fixture(t), pending = [];
  const detail = () => f.sender.getStatus().detail;
  f.sender.start(pc);
  assert.match(detail(), /Track count sent 0\./);
  f.sockets[0].send = (_packet, _port, _address, done) => pending.push(done);
  f.lease = { ...lease, track: 1 };
  f.step(50);
  f.lease.track = 2;
  f.step(100);
  assert.match(detail(), /Track count sent 0\./);
  f.lease.track = 3;
  pending[1](null);
  pending[0](null);
  assert.match(detail(), /Track count sent 2\./);
  f.step(150);
  pending[2](new Error('send failed'));
  assert.equal(f.sender.getStatus().state, 'error');
  assert.doesNotMatch(detail(), /Track count sent/);
});

test('receiver address changes discard the previous count and pending callbacks on the same socket', async t => {
  const mac = '04:12:bc:de:45:67', next = '10.10.1.98';
  const f = fixture(t, ip => '? (' + ip + ') at 4:12:bc:de:45:67 on en0 ifscope [ethernet]');
  f.sender.start('', mac);
  let nonce;
  const pending = [];
  f.sockets[0].send = (packet, _port, _address, done) => {
    if (packet[0] === 47) return pending.push(done);
    nonce = packet.toString().split('|')[1]; done(null);
  };
  async function verify(ip) {
    const beacon = 'FNMVIS1|' + ip + '|' + mac;
    await f.sender.onBoothBeacon(Buffer.from(beacon), ip, 9160);
    await f.sender.onBoothBeacon(Buffer.from(beacon + '|' + nonce), ip, 9160);
  }
  await verify(pc);
  f.step(50); pending[0](null);
  assert.match(f.sender.getStatus().detail, /Track count sent 0\./);
  f.lease = { ...lease, track: 1 };
  f.step(100);
  f.clock = 4000;
  await verify(next);
  assert.equal(f.sender.getStatus().address, next);
  assert.doesNotMatch(f.sender.getStatus().detail, /Track count sent/);
  f.lease.track = 2;
  f.step(4050); pending[2](null);
  pending[1](new Error('retired session'));
  assert.match(f.sender.getStatus().detail, /Track count sent 2\./);
  assert.equal(f.sockets.length, 1);
  f.sender.stop();
  assert.doesNotMatch(f.sender.getStatus().detail, /Track count sent/);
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
  f.lease = { ...lease, network: { ...network, address: '10.10.1.71' } };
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
    $null = $cfg.DJs.Add('10.10.1.72')
    $r = [Gaslight.Inputs]::new($cfg)
    $q = 0
    foreach ($b in ($env:VISUALS_TEST_DATA -split ',')) {
      $packet = [Convert]::FromBase64String($b)
      $path = $null
      $arg = $null
      if (![Gaslight.Osc]::TryDecode($packet, [ref]$path, [ref]$arg)) { throw 'Decode failure' }
      if (!$r.Input('10.10.1.72', $path, $arg, $q * 1000)) { throw 'Parser rejection' }
      if ($r.Input('10.10.1.72', $path, $arg, $q * 1000 + 1)) { throw 'Unexpected replay' }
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

test('PRO DJ LINK keeps tempo and confirmed track changes through USB loss and recovery', async t => {
  const { PassThrough } = require('node:stream');
  const { LightingConnectors } = require('../dist/main/lighting-connectors');
  const { LightingSeratoReader } = require('../dist/main/lighting-serato');
  const { DjayReader } = require('../dist/main/djay-reader');
  const f = fixture(t);
  const ports = new Map(), ticks = new Map(), tempos = [], tracks = [];
  const helper = Object.assign(new EventEmitter(), { stdout: new PassThrough(), exitCode: null });
  const report = value => helper.stdout.write(JSON.stringify(value) + '\n');
  helper.kill = () => { helper.exitCode = 0; helper.emit('exit'); helper.emit('close'); };
  // Exercise the production parsers, polling callbacks and OSC encoder without
  // real DJ sockets, application databases, MIDI devices or a lighting desk.
  t.mock.method(require('node:child_process'), 'spawn', () => helper);
  t.mock.method(LightingSeratoReader.prototype, 'poll', async () => {});
  t.mock.method(DjayReader.prototype, 'read', () => null);
  t.mock.method(require('node:perf_hooks').performance, 'now', () => f.clock);
  t.mock.method(global, 'setInterval', (fn, ms) => { ticks.set(ms, fn); return {unref(){}}; });
  let status = {};
  const c = new LightingConnectors({
    helperPath: process.execPath,
    onStatus(s) { status = { ...status, ...s }; f.lease = { ...f.lease, bpm: status.bpm }; },
    onTempo(value) { tempos.push(value); },
    onTrack(kind, label, key) { tracks.push([kind, key]); f.lease = { ...f.lease, track: tracks.length }; },
    onA9(value) { f.sender.onA9(value); },
  });
  c.bind = async port => {
    const socket = Object.assign(new EventEmitter(), { setBroadcast(){}, close(){} });
    ports.set(port, socket);
    return socket;
  };
  t.after(() => c.stop());
  await c.start(network);
  f.sender.start(pc);
  const session = f.frames[0].values[1];
  function link(at, id, bpm) {
    f.clock = at;
    const send = (port, type, buf) => {
      buf.write('Qspt1WmJOL'); buf[10] = type;
      buf.write(type === 3 ? 'DJM-A9' : 'CDJ-3000X', 11);
      ports.get(port).emit('message', buf, {address:'10.10.1.24'});
    };
    const mix = Buffer.alloc(45); mix[37] = 1; send(50001, 3, mix);
    const deck = Buffer.alloc(212); deck[33] = deck[40] = deck[42] = 1; deck[41] = 2;
    deck.writeUInt32BE(id, 44); deck[123] = 3; deck[137] = 64; send(50002, 10, deck);
    const beat = Buffer.alloc(96); beat[33] = 1; beat.writeUInt32BE(1048576, 84);
    beat.writeUInt16BE(bpm * 100, 90); send(50001, 40, beat);
    ticks.get(500)(); f.step(at);
    assert.equal(status.error, null);
    assert.equal(f.frames.at(-1).values[1], session);
  }
  const usb = (connected, changed = true) => report({type:'usb', connected, changed, sources:connected ? 1 : 0});
  const knobs = () => report({type:'a9',messages:[[176,9,18],[176,8,52],[176,7,90],[176,11,105]]});
  const last = () => f.frames.at(-1).values.slice(3).map(Number);
  const dry = [0,0,-1,-1,-1,-1,-1];
  usb(false, false);
  link(500, 5, 125);
  assert.deepEqual(last(), [0,125,...dry]);
  assert.equal(status.tempoSource,'Native CDJ');
  assert.equal(status.a9USB, false);
  usb(true); knobs(); report({type:'tempo',bpm:131});
  link(1000, 5, 125);
  assert.equal(status.tempoSource,'A9 USB');
  assert.deepEqual(last(), [0,131,0,0,-1,18,105,52,90]);
  usb(false);
  // Late queued MIDI after disconnect must not revive the old track's effects.
  knobs(); report({type:'tempo',bpm:131});
  link(1500, 6, 126);
  assert.equal(status.a9USB, false);
  assert.deepEqual(last(), [0,126,...dry]);
  assert.equal(tempos.at(-1),126);
  link(2500, 6, 126); link(3500, 6, 126);
  assert.deepEqual(last(), [1,126,...dry]);
  assert.deepEqual(tracks, [['cdj','cdj:1:1:2:1:6']]);
  usb(true); link(4000, 6, 126);
  assert.equal(status.a9USB, true);
  assert.deepEqual(last(), [1,126,...dry]);
  knobs(); link(4500, 6, 126);
  assert.equal(last().at(-1), 90);
  usb(true, false); link(5500, 6, 126);
  assert.equal(last().at(-1), 90);
  // No disconnect event, just a stalled helper. Deck packets continue.
  link(6500, 6, 127); link(7500, 6, 127);
  assert.deepEqual(last(), [1,127,...dry]);
  assert.equal(status.a9USB, false);
  f.clock = 11000; ticks.get(500)(); f.step(f.clock);
  assert.equal(status.bpm, null);
  assert.deepEqual(last(), [1,0,...dry]);
  assert.equal(f.sockets.length, 1);
  assert.equal(tracks.length, 1);
  // A LAN outage during a transition must not confirm a new song immediately.
  link(12000, 7, 130);
  link(18000, 7, 130);
  assert.equal(tracks.length, 1);
  link(20000, 7, 130);
  assert.equal(tracks.length, 2);
});
