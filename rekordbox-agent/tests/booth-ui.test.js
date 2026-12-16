const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { visualDestination } = require('../dist/main/visuals-profile');

async function screen(file, bridge) {
  const nodes = {};
  const html = fs.readFileSync('src/renderer/index.html', 'utf8');
  const el = id => {
    assert.ok(html.includes('id="' + id + '"'), 'Missing control ' + id);
    return nodes[id] ||= { style:{}, value:'', addEventListener(type, fn) { this[type] = fn; } };
  };
  vm.runInNewContext(fs.readFileSync('src/renderer/' + file + '.js','utf8'), {
    window:{ bridge }, document:{ getElementById:el }
  });
  await new Promise(setImmediate);
  return el;
}

test('saved targets are wired private IPv4 literals or an explicit clear', () => {
  assert.equal(visualDestination(' 192.168.1.33 '), '192.168.1.33');
  assert.equal(visualDestination('  '), '');
  for(const bad of ['172.32.1.1','127.0.0.1','10.0.0.255','10.0.0.0','192.168.1.33:9160','pc.local',{},null,42])
    assert.throws(() => visualDestination(bad));
});

test('crew preset and address edits never enable a sender and are distinct from MA ownership', async () => {
  let address = '10.12.15.42', lighting, sent = 0;
  const bridge = {
    onLightingStatus(fn){ lighting=fn; }, onVisualsStatus(){},
    async getLightingStatus(){return {enabled:false,state:'off'};},
    async getVisualsStatus(){return {address:'',savedAddress:address,state:'off'};},
    async saveVisualsAddress(value){address=visualDestination(value);return address;},
    async startVisuals(){sent++;}
  };
  const el = await screen('visuals',bridge);
  const input=el('visuals-address'), save=el('visuals-save'), send=el('visuals-toggle');
  assert.equal(input.value,address);
  assert.ok(send.disabled && save.disabled);
  input.value='192.168.1.42'; input.input(); await save.click();
  assert.equal(address,'192.168.1.42');
  assert.equal(send.disabled,true);
  lighting({state:'ready',enabled:true,visualsSource:'192.168.1.11'});
  assert.equal(send.disabled,false);
  assert.match(el('visuals-source').textContent,/192\.168\.1\.11/);
  assert.equal((await screen('visuals',bridge))('visuals-address').value,address);
  input.value='';input.input();await save.click();
  assert.equal(address,'');assert.equal(sent,0);
});

test('USB check renders both decks, clears disconnected levels and yields to Music connectors',async()=>{
  let lighting,update;
  const off={running:false,connected:false,values:Array(6).fill(-1)};
  const el=await screen('eq-check',{
    onLightingStatus(fn){lighting=fn;},onEQCheck(fn){update=fn;},
    async getLightingStatus(){return {enabled:false};},async getEQCheck(){return off;},
    async setEQCheck(enabled){return {...off,running:enabled};}
  });
  await el('eq-toggle').click();
  update({running:true,connected:true,values:[0,64,127,63,65,-1]});
  assert.equal(el('eq-panel').hidden,false);
  assert.equal(el('eq-0').textContent,'0');
  assert.equal(el('eq-2').textContent,'127');
  assert.equal(el('eq-4').className,'centered');
  assert.equal(el('eq-5').textContent,'—');
  assert.match(el('eq-count').textContent,/5 of 6 detected.*3 centered/);
  update({...off,running:true,values:[64,64,64,64,64,64]});
  assert.equal(el('eq-4').textContent,'—');
  update(off);lighting({enabled:true});
  assert.equal(el('eq-panel').hidden,true);
  assert.equal(el('eq-toggle').disabled,true);
  const ready={enabled:true,state:'ready',a9Fresh:true,a9USB:false,tempoSource:'Native CDJ'};
  lighting(ready);
  assert.match(el('eq-detail').textContent,/Network only.*CDJ tempo.*effects are off/);
  lighting({...ready,tempoSource:null});
  assert.match(el('eq-detail').textContent,/Waiting for CDJ tempo/);
  lighting({...ready,a9Fresh:false});
  assert.match(el('eq-detail').textContent,/Waiting for A9 on-air/);
  lighting({...ready,a9USB:true});
  assert.match(el('eq-detail').textContent,/USB connected/);
});
