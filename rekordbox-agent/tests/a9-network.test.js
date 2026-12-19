const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { A9NetworkEQ, decodeA9NetworkEQ } = require('../dist/main/a9-network');
const { A9Input } = require('../dist/main/a9-controls');
const { LightingConnectors } = require('../dist/main/lighting-connectors');
const { LightingController } = require('../dist/main/lighting-controller');

const net = { address:'192.168.32.90', netmask:'255.255.255.192', broadcast:'192.168.32.127' };
const ip = '192.168.32.74', other = '192.168.32.75';
const dry = { low:-1, mid:-1, high:-1, effect:-1, depth:0, cross:-1, fx:0 };
const left = { ...dry, low:127, mid:64, high:0 };
const right = { ...dry, low:30, mid:20, high:10 };
function packet(size, type) {
  const b = Buffer.alloc(size);
  b.write('Qspt1WmJOL'); b[10] = type; b.write('DJM-A9',11);
  return b;
}
function mixer(size = 266) {
  const b = packet(size,0x39);
  if (size === 266) { b[30] = 0x3a; b[31] = 3; }
  b.set([0,128,111,255],63); b.set([20,40,129,60],87);
  b[71] = b[95] = 255;
  // Neither the fourth-band placeholders nor any FX or crossfader fields should leak through.
  b[180] = 99; b[200] = 127;
  return b;
}
const air = (...channels) => ({ channels, a9Fresh:true });
function fixture() {
  const sent = [];
  const controls = new A9Input(s => sent.push(s));
  const eq = new A9NetworkEQ(net, controls);
  return { eq, sent, observe:(addr,t) => eq.onAir(addr,t,packet(45,3)), last:() => sent.at(-1), sample:(t,addr=ip,gate=air(2)) => eq.receive(mixer(),addr,t,gate) };
}

test('two A9 layouts map the physical 3-band strips and reject invalid data', () => {
  for (const size of [248,266]) {
    const raw = mixer(size);
    assert.deepEqual(decodeA9NetworkEQ(raw), [[176,7,0],[176,8,64],[176,9,127],[176,14,10],[176,15,20],[176,21,30]]);
    for (const [offset,val] of [[0,1],[10,0x29],[16,0],[20,1],[36,11],[69,20],[94,3],[120,3]]) {
      const malformed = Buffer.from(raw); malformed[offset]=val;
      assert.equal(decodeA9NetworkEQ(malformed),null);
    }
    assert.equal(decodeA9NetworkEQ(Buffer.concat([raw,Buffer.alloc(1)])),null);
  }
  for(const short of [mixer(248),mixer(266)]) {
    for(let i=0;i<short.length;i++) assert.equal(decodeA9NetworkEQ(short.subarray(0,i)),null);
  }
  assert.equal(decodeA9NetworkEQ(packet(248,0x39)), null);
  assert.equal(decodeA9NetworkEQ(mixer().fill(0,30,32)), null);
  assert.equal(decodeA9NetworkEQ(null),null);
});

test('admission requires a fresh A9 on the selected subnet, matched IP, and repeated readings', () => {
  for(const address of [net.address, net.broadcast, '192.168.32.64','192.168.32.20','10.2.1.22','127.0.0.1','8.8.8.8','bad']) {
    const f = fixture(); f.observe(address,0); f.sample(100,address); f.sample(200,address);
    assert.equal(f.sent.length,0,address);
  }
  const f=fixture();
  const malformed = packet(45,3); malformed[37] = 3;
  f.eq.onAir(ip,0,malformed);
  f.sample(0); f.sample(200); f.observe(ip,300);
  f.sample(400,other); f.sample(600,other); f.sample(650); f.sample(651);
  assert.equal(f.eq.fresh(651),false);
  assert.equal(f.sent.length,0);
  f.sample(900); assert.equal(f.eq.fresh(900),true);
  assert.deepEqual(f.last(),left);
  f.sample(1000,ip,air(3)); assert.deepEqual(f.last(),right);
  f.sample(1200,ip,air(2,3)); assert.deepEqual(f.last(),{...dry,low:79,mid:42,high:5});
  f.sample(1400,ip,air()); assert.deepEqual(f.last(),dry);
});

test('stale mixer, expired on-air reports and competing mixer IPs require new data', () => {
  const f=fixture();
  f.observe(ip,0); f.sample(100); f.sample(350);
  assert.equal(f.eq.fresh(1350),false); assert.deepEqual(f.last(),dry);
  f.sample(1400); assert.deepEqual(f.last(),dry);
  f.sample(1600); f.sample(2200); f.sample(2800);
  assert.deepEqual(f.last(),left);
  f.sample(3000); assert.deepEqual(f.last(),dry);
  f.observe(ip,3200); f.sample(3300); f.sample(3550);
  f.observe(other,3570); assert.deepEqual(f.last(),dry);
  f.sample(3600,other); f.sample(3850,other);
  assert.equal(f.eq.fresh(4000),false);
  f.observe(other,6300); f.sample(6500,other); f.sample(6750,other);
  assert.deepEqual(f.last(),dry);
  f.sample(7000,other); assert.deepEqual(f.last(),left);
});

test('existing listeners gate EQ on air, prioritize USB, and never use cached LAN data on unplug', async t => {
  const { LightingSeratoReader } = require('../dist/main/lighting-serato');
  const { DjayReader } = require('../dist/main/djay-reader');
  const ports = new Map(), timers = new Map(), values = [];
  let now=0, status;
  const helper = Object.assign(new EventEmitter(), { stdout:new PassThrough(), exitCode:null });
  helper.kill = () => {helper.exitCode=0;helper.emit('exit');helper.emit('close');};
  const msg = data => helper.stdout.write(JSON.stringify(data)+'\n');
  t.mock.method(require('node:child_process'), 'spawn', () => helper);
  t.mock.method(LightingSeratoReader.prototype, 'poll', async () => {});
  t.mock.method(DjayReader.prototype, 'read', () => null);
  t.mock.method(require('node:perf_hooks').performance, 'now', () => now);
  t.mock.method(global, 'setInterval', (fn,ms) => {timers.set(ms,fn); return {unref(){}};});
  const c = new LightingConnectors({ helperPath:process.execPath,
    onA9:s=>values.push(s), onStatus:s=>status=s, onTrack:assert.fail, onTempo:assert.fail });
  c.bind = async port => {
    const socket = Object.assign(new EventEmitter(), {setBroadcast(){},send:assert.fail,close(){}});
    ports.set(port,socket); return socket;
  };
  t.after(()=>c.stop());
  await c.start(net);
  assert.deepEqual([...ports.keys()].sort(),[50000,50001,50002]);
  const at = (time,port,p) => {now=time; ports.get(port).emit('message',p,{address:ip});};
  const flags = packet(45,3); flags[37]=1;
  const sample = ms => at(ms,50002,mixer());
  const usb = connected => msg({type:'usb',connected,sources:connected?1:0});
  const poll = t => {now=t;timers.get(500)();return values.at(-1);};
  at(0,50001,flags); sample(100); sample(300); usb(false);
  assert.deepEqual(poll(500),left); assert.equal(status.a9NetworkEQ,true);
  assert.deepEqual(status.deckReadout, [
    { channel:2, player:1, fader:null, onAir:true, playing:null, identified:false },
    { channel:3, player:2, fader:null, onAir:false, playing:null, identified:false }
  ]);
  flags[37]=0; at(600,50001,flags); assert.deepEqual(values.at(-1),dry);
  flags[37]=1; at(700,50001,flags); assert.deepEqual(values.at(-1),left);
  usb(true); assert.deepEqual(values.at(-1),dry);
  msg({type:'a9',messages:[[176,9,12],[176,18,127],[176,19,0]]});
  const cdj = packet(212,10);
  cdj.write('CDJ-3000X',11); cdj[33]=cdj[40]=1; cdj[41]=2; cdj[42]=1;
  cdj.writeUInt32BE(6060,44); cdj[123]=3; cdj[137]=64;
  at(750,50002,cdj);
  cdj[33]=cdj[40]=2; cdj[41]=19; cdj[42]=8;
  at(760,50002,cdj);
  sample(800); sample(1000);
  assert.deepEqual(poll(1050),{...dry,low:12}); assert.equal(status.a9NetworkEQ,false);
  // CH2 endpoint alone is ambiguous. CH3 zero is a known closed fader.
  assert.deepEqual(status.deckReadout, [
    { channel:2, player:1, fader:null, onAir:true, playing:true, identified:true },
    { channel:3, player:2, fader:0, onAir:false, playing:true, identified:false }
  ]);
  msg({type:'a9',messages:[[176,18,64],[176,19,127]]});
  poll(1100);
  assert.deepEqual(status.deckReadout.map(d=>d.fader),[64,127]);
  usb(false); assert.deepEqual(values.at(-1),dry);
  sample(1200); assert.deepEqual(poll(1300),dry);
  assert.deepEqual(status.deckReadout.map(d=>d.fader),[null,null]);
  sample(1400); assert.deepEqual(poll(1500),left);
  assert.deepEqual(poll(2400),dry); assert.equal(status.a9NetworkEQ,false);
  const controller = new LightingController({ connectors:c, onStatus(){} });
  assert.equal(controller.getStatus().a9NetworkEQ,false);
  Object.assign(controller.current,{state:'ready',enabled:true});
  controller.owned=true;
  controller.musicStatus(status);
  assert.deepEqual(controller.getStatus().deckReadout,status.deckReadout);
  poll(3760);
  assert.ok(status.deckReadout.every(d=>d.onAir===null && d.playing===null && !d.identified));
  assert.equal((await controller.disable()).deckReadout,undefined);
});
