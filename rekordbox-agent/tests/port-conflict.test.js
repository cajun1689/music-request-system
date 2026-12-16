const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { LightingConnectors } = require('../dist/main/lighting-connectors');
const { LightingSeratoReader } = require('../dist/main/lighting-serato');
const { DjayReader } = require('../dist/main/djay-reader');

test('UDP 50001 conflict gives recovery steps only after capture fails and clears on reconnect', async t => {
  const network = { name: 'test', address: '10.0.0.5', broadcast: '10.0.0.255', netmask: '255.255.255.0', mac: '00:11:22:33:44:55' };
  const timers = new Map(), launches = [], status = {};
  let busy = true, helper;
  t.mock.method(require('node:child_process'), 'spawn', (_, args) => {
    launches.push(args);
    helper = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), exitCode: null,
      kill() { this.exitCode = 0; this.emit('exit'); this.emit('close'); },
    });
    return helper;
  });
  t.mock.method(LightingSeratoReader.prototype, 'poll', async () => {});
  t.mock.method(DjayReader.prototype, 'read', () => null);
  t.mock.method(global, 'setInterval', (fn, ms) => { timers.set(ms, fn); return { unref() {} }; });
  const connectors = new LightingConnectors({
    helperPath: process.execPath, onTempo: assert.fail, onTrack: assert.fail,
    onStatus: patch => Object.assign(status, patch),
  });
  connectors.bind = async port => {
    if (busy && port === 50001) throw Object.assign(new Error('busy'), { code: 'EADDRINUSE' });
    return Object.assign(new EventEmitter(), { setBroadcast() {}, send: assert.fail });
  };
  t.after(() => connectors.stop());
  const error = message => helper.stdout.write(JSON.stringify({ type: 'error', message }) + '\n');
  await connectors.start(network);
  assert.deepEqual(launches, [['--capture', 'test']]);
  timers.get(500)();
  assert.equal(status.error, null);
  error('DJ beat port is busy and packet capture is unavailable. Check local network/capture permission or close the conflicting app.');
  assert.match(status.error, /UDP 50001.*AnyDesk local discovery.*Music connectors off and back on/);
  const warning = status.error;
  timers.get(500)();
  assert.equal(status.error, warning);
  busy = false;
  await connectors.start(network);
  assert.deepEqual(launches, [['--capture', 'test'], []]);
  timers.get(500)();
  assert.equal(status.error, null);
  error('Unrelated receiver error');
  assert.equal(status.error, 'Unrelated receiver error');
});
