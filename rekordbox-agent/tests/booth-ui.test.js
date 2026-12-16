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

test('receiver MAC follows sender updates without an initial IP, then clears back to manual entry',async()=>{
  const receiver='00:11:22:33:44:55', started=[], saved=[];
  let lighting, update;
  const el=await screen('visuals',{
    onLightingStatus(fn){lighting=fn;}, onVisualsStatus(fn){update=fn;},
    async getLightingStatus(){return {enabled:false,state:'off'};},
    async getVisualsStatus(){return {address:'',savedAddress:'',savedMac:'',state:'off'};},
    async saveBoothMac(value){saved.push(value);return value.replaceAll('-',':');},
    async saveVisualsAddress(){assert.fail('Pinned receiver must block manual saves');},
    async startVisuals(ip){started.push(ip);return {state:'waiting',address:'',detail:'Finding receiver'};},
    async stopVisuals(){return {state:'off',address:''};}
  });
  const mac=el('visuals-mac'), save=el('visuals-mac-save'), clear=el('visuals-mac-clear');
  const ip=el('visuals-address'), send=el('visuals-toggle');
  mac.value='00-11-22-33-44-55'; mac.input(); await save.click();
  assert.equal(mac.value,receiver);
  assert.ok(ip.disabled && send.disabled);
  assert.deepEqual(started,[]);
  lighting({enabled:true,state:'ready'});
  assert.equal(send.disabled,false);
  await send.click();
  assert.deepEqual(started,['']);
  assert.ok(mac.disabled && save.disabled && clear.disabled && ip.disabled);
  assert.equal(el('visuals-detail').textContent,'Finding receiver');
  await clear.click();
  update({state:'sending',address:'10.0.0.44',savedAddress:'10.0.0.43',detail:'Sending'});
  assert.equal(ip.value,'10.0.0.44');
  update({state:'sending',address:'10.0.0.45',savedAddress:'10.0.0.45',savedMac:receiver,detail:'Sending'});
  assert.equal(ip.value,'10.0.0.45');
  await save.click(); await clear.click();
  await send.click();
  assert.ok(ip.disabled && !mac.disabled && !clear.disabled);
  assert.equal(ip.value,'10.0.0.45');
  assert.deepEqual(saved,['00-11-22-33-44-55']);
  ip.value='10.0.0.99'; ip.input(); await el('visuals-save').click();
  assert.equal(ip.value,'10.0.0.45');
  await clear.click();
  assert.equal(mac.value,'');
  assert.equal(ip.disabled,false);
  assert.deepEqual(saved,['00-11-22-33-44-55','']);
  await send.click();
  assert.deepEqual(started,['','10.0.0.45']);
});

test('a saved MAC blocks stale manual targets and invalid MAC edits never start output',async()=>{
  let calls=0;
  const el=await screen('visuals',{
    onLightingStatus(){}, onVisualsStatus(){},
    async getLightingStatus(){return {enabled:true,state:'ready'};},
    async getVisualsStatus(){return {state:'off',address:'',savedAddress:'10.0.0.15',savedMac:'00:11:22:33:44:55'};},
    async saveBoothMac(){throw new Error('Invalid Ethernet address');},
    async startVisuals(value){calls++;assert.equal(value,'');return {state:'waiting',address:'',detail:'Checking MAC'};}
  });
  const mac=el('visuals-mac'), send=el('visuals-toggle');
  assert.equal(mac.value,'00:11:22:33:44:55');
  assert.ok(el('visuals-address').disabled);
  mac.value='invalid'; mac.input(); await el('visuals-mac-save').click();
  assert.match(el('visuals-error').textContent,/Invalid Ethernet/);
  assert.equal(send.disabled,true);
  await send.click();
  assert.equal(calls,0);
  mac.value='00:11:22:33:44:55'; mac.input(); await send.click();
  assert.equal(calls,1);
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
  assert.equal(el('eq-status').textContent,'Checking');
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
  lighting({...ready,a9NetworkEQ:true});
  assert.match(el('eq-detail').textContent,/Network EQ/);
  assert.equal(el('eq-status').textContent,'Network EQ');
  lighting({...ready,a9USB:true,a9NetworkEQ:true});
  assert.match(el('eq-detail').textContent,/USB connected/);
});

test('the rehearsal test is hidden in production, restricted to the booth preset and disabled while sending', async()=>{
  let route=null,calls=0,lighting;
  const bridge={
    onLightingStatus(fn){lighting=fn;},onVisualsStatus(){},
    async getLightingStatus(){return {enabled:false,state:'off'};},
    async getVisualsStatus(){return {address:'',savedAddress:'10.12.15.42',state:'off',soundcheck:route};},
    async checkVisualScene(){calls++;return true;}
  };
  const regular=await screen('visuals',bridge);
  assert.ok(regular('soundcheck').hidden);
  await regular('test-scene').click();
  route={source:'10.12.15.12',destination:'10.12.15.42'};
  const el=await screen('visuals',bridge);
  assert.equal(el('soundcheck').hidden,false);
  assert.equal(calls,0);
  await el('test-scene').click();
  assert.equal(calls,1);
  assert.match(el('scene-result').textContent,/Test sent/);
  el('visuals-address').value='10.12.15.43';el('visuals-address').input();
  assert.equal(el('test-scene').disabled,true);
  lighting({enabled:true,state:'ready'});
  assert.ok(el('soundcheck').hidden);
  assert.equal(calls,1);
});

test('every main panel is an independent disclosure with the four booth panels open by default',()=>{
  const html=fs.readFileSync('src/renderer/index.html','utf8');
  const cards=[...html.matchAll(/<details class="card" id="([\w-]+)"([^>]*)>\s*<summary class="card-header">([\s\S]*?)<\/summary>/g)];
  assert.equal(cards.length,(html.match(/class="card"/g)||[]).length);
  assert.deepEqual(cards.map(m=>m[1]),[
    'lighting-card','visuals-card','status-card','shoutouts-card','requests-card','genre-votes-card',
    'fire-sale-card','device-pairing-card','configuration-card','manual-push-card','library-sync-card',
    'update-card','activity-log-card'
  ]);
  assert.deepEqual(cards.filter(m=>/\bopen\b/.test(m[2])).map(m=>m[1]),
    ['lighting-card','visuals-card','requests-card','genre-votes-card']);
  for(const [,id,attrs,header] of cards) {
    assert.doesNotMatch(attrs,/\bname\s*=/,id+' cannot close another panel');
    assert.match(header,/class="card-title"/,id);
    assert.doesNotMatch(header,/<(button|input|a|select)\b/,id);
  }
  const headers=cards.map(m=>m[3]).join('');
  for(const id of ['requests-count','genre-total','lighting-state','visuals-state','log-count','pairing-badge','fire-sale-status','shoutouts-count','status-badge','update-badge']) {
    assert.ok(headers.includes('id="'+id+'"'),id);
  }
  assert.match(html,/<details class="eq-section" id="eq-section">/);
  assert.match(html,/<details class="card" id="shoutouts-card" style="display:none/);
  const ids=[...html.split('<script>')[0].matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
});
