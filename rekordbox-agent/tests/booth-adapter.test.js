const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { boothNetworks, adapterChoices } = require('../dist/main/booth-adapter');
const { LightingController } = require('../dist/main/lighting-controller');

const wired = {name:'en9', address:'192.168.2.7', mac:'00:11:22:33:44:aa', broadcast:'192.168.2.255', netmask:'255.255.255.0'};
const wifi = {...wired, name:'en0', address:'192.168.2.8', mac:'02:11:22:33:44:bb'};

test('automatic allows discovery while a selected adapter follows its changed address', () => {
  const all = [wifi, wired];
  assert.deepEqual(boothNetworks(all, ''), all);
  const saved = adapterChoices(all, '').choices[1];
  assert.match(saved.label, /en9.*192\.168\.2\.7/);
  const moved = {...wired, name:'en10', address:'192.168.2.62', mac:wired.mac.toUpperCase()};
  const changed = [{...wifi, address:wired.address}, moved];
  assert.deepEqual(boothNetworks(changed, saved.value), [moved]);
  assert.equal(adapterChoices(changed, saved.value).selected, saved.value);
});

test('do not substitute other adapters on disconnection, invalid or duplicate MAC or IP', () => {
  for (const all of [[wifi], [wired, {...wifi,mac:wired.mac}], [wired,{...wifi,address:wired.address}]]) {
    assert.throws(() => boothNetworks(all,wired.mac), /missing or ambiguous/);
    assert.equal(adapterChoices(all,wired.mac).selected, 'unavailable');
    assert.deepEqual(boothNetworks(all,''), all);
  }
  for (const mac of ['00:00:00:00:00:00','ff:ff:ff:ff:ff:ff','01:10:99:88:aa:aa','bad']) {
    assert.deepEqual(adapterChoices([{...wifi,mac}], '').choices, []);
    assert.throws(() => boothNetworks([{...wifi,mac}], mac));
  }
});

test('offline Find MA cannot reuse a previous network when enabling after an adapter change', async t => {
  let saved = wifi.mac, started;
  const c = new LightingController({
    onStatus(){}, connectors:{async stop(){},async start(network){started = network;}},
    networkInterfaces:() => boothNetworks([wifi,wired],saved),
    socketFactory() {
      const socket = new EventEmitter();
      socket.bind = () => socket.emit('listening');
      socket.setBroadcast = socket.close = () => {};
      return socket;
    }
  });
  c.request = async op => ({address:'192.168.2.10', owner:c.ownerId, result:op === 'claim'?'claimed':op,leaseSeconds:10});
  t.after(() => c.disable());
  await c.find();
  assert.equal(c.canChangeAdapter(), true);
  saved = wired.mac;
  await c.enable();
  assert.equal(c.canChangeAdapter(), false);
  assert.deepEqual(started, wired);
  assert.deepEqual(c.getVisualLease().network, wired);
});

test('adapter picker shows the current address, locks while live and can clear a missing choice', async () => {
  const nodes = {};
  const node = id => nodes[id] ??= {style:{},addEventListener(k,v){this[k]=v;},
    replaceChildren(row){this.rows=[row];},add(row){this.rows.push(row);}};
  let saved = wired.mac, update;
  const bridge = {
    getLightingStatus:async()=>({state:'off',enabled:false}),onLightingStatus(fn){update=fn;},
    getBoothAdapters:async()=>adapterChoices([wifi],saved),
    saveBoothAdapter:async v => {saved=v;return adapterChoices([wifi],saved);}
  };
  runInNewContext(readFileSync('src/renderer/lighting.js','utf8'),{
    window:{bridge},document:{getElementById:node},Option:class {constructor(text,value){this.text=text;this.value=value;}}
  });
  await new Promise(setImmediate);
  const panel=node('lighting-settings'), picker=node('booth-adapter');
  panel.open=true; await panel.toggle();
  assert.equal(picker.value,'unavailable');
  assert.match(picker.rows[1].text,/en0.*192\.168\.2\.8/);
  update({enabled:true,state:'ready'}); assert.equal(picker.disabled,true);
  picker.value='';await picker.change();assert.equal(saved,wired.mac);
  update({enabled:false,state:'off'});await picker.change();assert.equal(saved,'');
});

const masked = '02:00:00:00:00:00';
const en0 = {...wifi, mac:masked}, en9 = {...wired, mac:masked};

test('macOS masked MACs require a unique, explicitly named interface and address', () => {
  const list = adapterChoices([en0,en9], 'if:en9');
  assert.deepEqual(list.choices.map(c=>c.value), ['if:en0','if:en9']);
  assert.match(list.choices[1].label, /interface only/);
  assert.equal(list.selected, 'if:en9');
  assert.throws(()=>boothNetworks([en9], masked));
  assert.equal(adapterChoices([en9], masked).selected, 'unavailable');
  assert.equal(adapterChoices([wired], '').choices[0].value, wired.mac);
  assert.deepEqual(boothNetworks([en0,en9], ''), [en0,en9]);
  for (const rows of [[en0],[wired],[en0,{...en9,address:en0.address}],[en9,{...en0,name:'en9'}]]) {
    assert.throws(()=>boothNetworks(rows, 'if:en9'));
  }
});

function simulatedBooth(t, networks, onBoothBeacon) {
  const socket = new EventEmitter(), sent = [], events = [];
  socket.bind = () => socket.emit('listening');
  socket.setBroadcast = socket.close = () => {};
  const c = new LightingController({
    onStatus(){}, networkInterfaces:networks, socketFactory:()=>socket, onBoothBeacon,
    connectors:{async start(n){events.push(['start',n.address]);},async stop(){events.push(['stop']);}}
  });
  c.request = async (op, address, n) => {
    sent.push([op, n.address]);
    return {address:'192.168.2.10', owner:c.ownerId, result:op === 'claim'?'claimed':op, leaseSeconds:10};
  };
  t.after(()=>c.disable());
  return {socket,c,sent,events};
}

test('a changed or missing preferred interface drops the lease before reconnecting on its current IP', async t => {
  let rows = [en0,en9];
  const {c,sent,events} = simulatedBooth(t, ()=>boothNetworks(rows, 'if:en9'));
  await c.enable();
  const lease = c.getVisualLease();
  await c.tick();
  assert.equal(c.getVisualLease().generation, lease.generation);
  const changed = {...en9,address:'192.168.2.42'};
  rows = [{...en0,address:en9.address}, changed];
  sent.length = 0;
  await c.tick();
  assert.equal(c.getVisualLease(), null);
  assert.deepEqual(sent, []);
  assert.deepEqual(events, [['start',en9.address],['stop']]);
  await c.tick();
  assert.equal(c.getVisualLease().network.address, changed.address);
  assert.ok(c.getVisualLease().generation > lease.generation);
  assert.ok(sent.every(([,ip]) => ip === changed.address));
  rows = [en0,{...changed,netmask:'255.255.255.128',broadcast:'192.168.2.127'}];
  await c.tick();
  assert.equal(c.getVisualLease(), null);
  await c.tick();
  assert.equal(c.getVisualLease().network.netmask, '255.255.255.128');
  rows = [en0];
  sent.length = 0;
  await c.tick(); await c.tick();
  assert.equal(c.getVisualLease(), null);
  assert.deepEqual(sent, []);
  rows = [en9];
  await c.tick();
  assert.equal(c.getVisualLease().network.address, en9.address);
});

test('only live local ASCII booth beacons reach the isolated callback on the lighting socket', async t => {
  const received = [];
  const {c,socket} = simulatedBooth(t, ()=>[wired], (...args)=>{
    received.push(args);
    if (received.length === 1) throw Error('isolated');
    return Promise.reject(Error('async failure'));
  });
  const good = Buffer.from('FNMVIS1|ABC|123');
  const send = (data=good,address='192.168.2.12') => socket.emit('message', data, {address,port:9160});
  await c.open();
  send();
  await c.enable();
  for (const invalid of ['FNMVIS1|','FNMVIS1|a\0','FNMVIS2|a','FNMVIS1|é','/fnm/ma']) send(Buffer.from(invalid));
  send(good,'192.168.5.20');send(good,'8.8.8.8');
  assert.deepEqual(received,[]);
  send();
  assert.deepEqual(received,[[good,'192.168.2.12',9160]]);
  send();
  await new Promise(setImmediate);
  assert.equal(c.getStatus().state,'ready');
  c.visualLeaseUntil=Date.now()-1;
  send();
  assert.equal(received.length,2);
});
