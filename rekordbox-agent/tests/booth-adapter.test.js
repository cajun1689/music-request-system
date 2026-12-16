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
  assert.equal(started, wired);
  assert.equal(c.getVisualLease().network, wired);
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
