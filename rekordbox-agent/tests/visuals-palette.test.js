const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { LightingController } = require('../dist/main/lighting-controller');
const { decodeOSCString, oscString, parseMAPalette } = require('../dist/main/lighting-protocol');
const { VisualsSender } = require('../dist/main/visuals-sender');

const ma = '10.1.2.41', pc = '10.1.2.99';
const network = { name: 'en0', address: '10.1.2.11', broadcast: '10.1.2.255', netmask: '255.255.255.0' };
const report = 'v1|M123T4S1|57|club|28|16|35';
const packet = (value = report, path = '/fnm/ma', type = ',s') =>
  Buffer.concat([oscString(path), oscString(type), oscString(value)]);

test('only canonical MA monitor messages and known cue ranges are accepted', () => {
  for (const state of ['opening|12|0|0', 'white|12|0|0', 'club|0|1|0', 'club|1|0|0',
    'hold|0|0|0', 'stop|0|0|0', 'early|0|0|0']) {
    const value = 'v1|M1|2147483647|' + state;
    assert.equal(parseMAPalette(packet(value)), value);
  }
  for (const value of ['v2|M1|2|club|1|0|0', 'v1||1|club|1|0|0', 'v1|M!|1|stop|0|0|0',
    'v1|M1|0|club|1|0|0', 'v1|M1|01|stop|0|0|0', 'v1|M1|2147483648|club|1|0|0',
    'v1|M1|1|club|29|0|0', 'v1|M1|1|club|1|17|0', 'v1|M1|1|club|1|0|36',
    'v1|M1|1|club|0|0|1', 'v1|M1|1|opening|2|0|0', 'v1|M1|1|hold|0|1|0',
    'v1|M1|1|unknown|0|0|0', report + '|extra']) {
    assert.equal(parseMAPalette(packet(value)), null, value);
  }
  const badPadding = packet();
  badPadding[11] = 1;
  for (const data of [packet(report, '/fnm/dj'), packet(report, '/fnm/ma', ',i'),
    badPadding, packet().subarray(0, -1), Buffer.concat([packet(), Buffer.alloc(4)])]) {
    assert.equal(parseMAPalette(data), null);
  }
});

async function booth(t) {
  const input = new EventEmitter(), frames = [], reports = [], statuses = [];
  let commands = 0;
  input.send = () => { commands++; };
  input.bind = port => { assert.equal(port, 9150); input.emit('listening'); };
  input.setBroadcast = input.close = () => {};
  const lighting = new LightingController({
    connectors: {}, onStatus() {}, socketFactory: () => input,
    onPalette(source, value) { reports.push(value); sender.onPalette(source, value); },
  });
  let now = 0;
  const sender = new VisualsSender({
    lease: () => lighting.getVisualLease(), now: () => now, onStatus: value => statuses.push(value),
    socketFactory() {
      const socket = new EventEmitter();
      socket.bind = (port, address, ready) => { assert.deepEqual([port, address], [0, network.address]); ready(); };
      socket.close = () => {};
      socket.send = (data, port, address, done) => frames.push({ socket, data, port, address, done });
      return socket;
    },
  });
  t.after(() => { sender.stop(); lighting.closeSocket(); assert.equal(commands, 0); });
  await lighting.open();
  Object.assign(lighting, { network, owned: true, connectorRunning: true, visualLeaseUntil: Date.now() + 12000 });
  Object.assign(lighting.current, { enabled: true, state: 'ready', address: ma });
  return { lighting, sender, frames, reports, statuses,
    receive: (address = ma, data = packet()) => input.emit('message', data, { address }),
    step: (ms = 1000) => { now += ms; sender.pump(); },
  };
}

test('explicit DJ output relays an MA report once on the same socket and leaves the DJ stream intact', async t => {
  const { sender, frames, receive, step } = await booth(t);
  receive();
  assert.equal(frames.length, 0);
  sender.start(pc);
  receive();
  assert.equal(frames.length, 1);
  const dj = decodeOSCString(frames[0].data, '/fnm/dj').split('|');
  assert.deepEqual([dj[0], dj[2]], ['v2', '1']);
  frames[0].done(null);
  receive();
  assert.equal(frames[1].socket, frames[0].socket);
  assert.deepEqual([frames[1].port, frames[1].address], [9160, pc]);
  assert.equal(decodeOSCString(frames[1].data, '/fnm/palette'), 'v1|' + dj[1] + '|M123T4S1|57|club|28|16|35');
  frames[1].done(new Error('lost palette'));
  step();
  assert.equal(frames.length, 3);
  assert.deepEqual(decodeOSCString(frames[2].data, '/fnm/dj').split('|').slice(0, 3), ['v2', dj[1], '2']);
  sender.stop();
  receive();
  assert.equal(frames.length, 3);
});

test('wrong source, stale lease, standby and network changes cannot relay or issue lighting commands', async t => {
  const { lighting, sender, frames, reports, receive } = await booth(t);
  sender.start(pc);
  frames[0].done(null);
  receive(pc);
  receive(ma, packet('invalid'));
  lighting.owned = false;
  receive();
  lighting.owned = true;
  lighting.current.state = 'standby';
  receive();
  lighting.current.state = 'ready';
  lighting.visualLeaseUntil = Date.now() - 1;
  receive();
  assert.deepEqual(reports, []);
  lighting.visualLeaseUntil = Date.now() + 12000;
  sender.onPalette(pc, report);
  sender.onPalette(ma, report + '|extra');
  lighting.network = { ...network, name: 'en1' };
  receive();
  lighting.network = network;
  lighting.closeSocket();
  receive();
  assert.deepEqual(reports, [report]);
  assert.equal(frames.length, 1);
});

test('on ownership handoff, wait for the first successful DJ frame in the new session and never replay', async t => {
  const { lighting, sender, frames, receive, step } = await booth(t);
  sender.start(pc);
  frames[0].done(null);
  lighting.visualGeneration++;
  receive();
  step();
  receive();
  assert.equal(frames.length, 2);
  const session = frame => decodeOSCString(frame.data, '/fnm/dj').split('|')[1];
  assert.notEqual(session(frames[0]), session(frames[1]));
  frames[1].done(null);
  assert.equal(frames.length, 2);
  receive();
  assert.equal(decodeOSCString(frames[2].data, '/fnm/palette'), 'v1|' + session(frames[1]) + '|' + report.slice(3));
});

test('a failed first frame or a late callback from a previous socket cannot enable the relay', async t => {
  const { sender, frames, receive } = await booth(t);
  sender.start(pc);
  sender.stop();
  sender.start(pc);
  frames[0].done(null);
  receive();
  assert.equal(frames.length, 2);
  frames[1].done(new Error('DJ send failed'));
  receive();
  assert.equal(frames.length, 2);
  assert.equal(sender.getStatus().state, 'error');
});

test('live cue keeps the UDP detail and EQ, prefers flows, and silently renews until 3.8 seconds of silence', async t => {
  const { sender, frames, receive, step, statuses } = await booth(t);
  sender.start(pc);
  frames[0].done(null);
  const original = sender.getStatus();
  receive();
  assert.deepEqual(sender.getStatus(), { ...original, detail: original.detail + ' grandMA flow 16.' });
  const count = statuses.length;
  step();
  frames.at(-1).done(null);
  receive(ma, packet('v1|M123T4S1|58|club|28|16|12'));
  step(3799);
  frames.at(-1).done(null);
  assert.equal(statuses.length, count);
  receive(pc);
  step(1);
  assert.deepEqual(sender.getStatus(), original);
  assert.equal(statuses.length, count + 1);
});

test('a change of mode, ownership generation or standby clears any previous cue', async t => {
  const { lighting, sender, frames, receive, step } = await booth(t);
  sender.start(pc);
  frames[0].done(null);
  receive(ma, packet('v1|M1|1|club|3|0|1'));
  assert.match(sender.getStatus().detail, /grandMA palette 3\.$/);
  receive(ma, packet('v1|M1|2|hold|0|0|0'));
  assert.match(sender.getStatus().detail, /grandMA hold\.$/);
  lighting.visualGeneration++;
  step();
  assert.doesNotMatch(sender.getStatus().detail, /grandMA/);
  frames.at(-1).done(null);
  assert.doesNotMatch(sender.getStatus().detail, /grandMA/);
  receive();
  assert.match(sender.getStatus().detail, /grandMA flow 16\.$/);
  lighting.owned = false;
  step();
  assert.equal(sender.getStatus().state, 'waiting');
  assert.doesNotMatch(sender.getStatus().detail, /grandMA/);
});

test('Windows accepts the paired Mac datagrams, selects the live flow and clears it on signal loss', async t => {
  const { spawnSync } = require('node:child_process');
  const { sender, frames, receive } = await booth(t);
  sender.start(pc);
  frames[0].done(null);
  receive();
  const script = `
    $ErrorActionPreference = 'Stop'
    $base = (Resolve-Path visuals/windows).Path
    $files = @('Setup.cs','Inputs.cs','Director.cs','Osc.cs') | ForEach-Object { Join-Path $base $_ }
    Add-Type -Path $files -CompilerOptions /langversion:5
    $root = '/composition/layers/2/clips/2/video/effects/duotone/'
    $ini = [IO.File]::ReadAllText((Join-Path $base 'Gaslight.ini'))
    $ini = $ini.Replace('Bind=127.0.0.1','Bind=${pc}').Replace('DJ=','DJ=${network.address}').Replace('Playlist=Audio','Playlist=DJTrack')
    $ini = $ini.Replace('PaletteRelay=false','PaletteRelay=true').Replace('Color1=',"Color1=$($root)effect/color1").Replace('ColorMix=',"ColorMix=$($root)opacity")
    $cfg = [Gaslight.Setup]::new($ini,[IO.File]::ReadAllText((Join-Path $base 'Palettes.txt')))
    $cfg.LoadFlows([IO.File]::ReadAllText((Join-Path $base 'Flows.txt')))
    $cfg.CheckLive()
    $sent = @{}
    $d = [Gaslight.Director]::new($cfg, [Action[bool,string,object]]{param($syn,$path,$value)
      if ($syn -or !$path.StartsWith($root)) {throw 'Unexpected command'}
      $sent[$path] = [Gaslight.Osc]::Encode($path,$value)
    })
    foreach ($b in ($env:VISUALS_TEST_DATA -split ',')) {
      $wire = [Convert]::FromBase64String($b)
      $path = $arg = $null
      if (![Gaslight.Osc]::TryDecode($wire,[ref]$path,[ref]$arg)) {throw 'Decode failure'}
      if (!$d.Data.Input('${network.address}',$path,$arg,0)) {throw 'Rejected frame'}
    }
    $d.Tick(0)
    $d.Tick(3000)
    if ($d.ColorState -ne 'Flow 16  PURPLE GOLD FLOW' -or $sent.Count -ne 2 -or
        ![BitConverter]::ToString($sent[$root+'effect/color1']).EndsWith('2C-72-00-00-66-00-FF-FF')) {throw 'Wrong Arena RGBA'}
    $d.Tick(3800)
    if ($d.Faults -or $d.SceneChanges -or $d.ColorState -ne 'dry' -or
        ![BitConverter]::ToString($sent[$root+'opacity']).EndsWith('2C-66-00-00-00-00-00-00')) {throw 'Effect did not release'}
  `;
  const result = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', timeout: 15000,
    env: { ...process.env, VISUALS_TEST_DATA: frames.map(frame => frame.data.toString('base64')).join(',') },
  });
  if (result.error?.code === 'ENOENT') return t.skip('PowerShell 7 is required to test both ends');
  assert.equal(result.status, 0, result.stderr || String(result.error));
});
