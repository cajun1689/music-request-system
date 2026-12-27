const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function fixture(overrides={}){
 const nodes=new Map();const node=id=>{if(!nodes.has(id))nodes.set(id,{style:{},value:'',handlers:{},addEventListener(name,f){this.handlers[name]=f;}});return nodes.get(id);};
 const state={enabled:true,state:'ready',address:'10.10.1.241',bpm:120,tempoSource:'A9 USB',timer:false,colors:false,opening:false,error:null};let update;
 const bridge={onLightingStatus:f=>{update=f;},getLightingStatus:async()=>state,startClubNight:async()=>state,stopClubShow:async()=>state,whiteOnly:async()=>state,findLighting:async()=>state,...overrides};
 vm.runInNewContext(fs.readFileSync('src/renderer/lighting.js','utf8'),{window:{bridge},document:{getElementById:node}});
 return{node,state,update:s=>update(s),click:id=>node(id).handlers.click()};
}
test('second operator joins and leaves with no music or fog',async()=>{
 const f=fixture({joinLights:async code=>{
   assert.equal(code,'73527283');return {...f.state,guest:true,buildup:'ready'};
 },setLightingEnabled:async enabled=>{assert.equal(enabled,false);return {...f.state,state:'off',enabled:false};}});
 await Promise.resolve();f.update({...f.state,state:'off',enabled:false});
 f.node('lighting-code').value='73527283';await f.click('lighting-join');
 assert.equal(f.node('lighting-code').value,'');assert.equal(f.node('lighting-enabled').checked,false);
 assert.equal(f.node('lighting-join').textContent,'Leave Lights');assert.equal(f.node('lighting-fog').disabled,true);
 for(const b of ['start','stop','white','buildup'])assert.equal(f.node('lighting-'+b).disabled,false);
 await f.click('lighting-join');assert.equal(f.node('lighting-join').textContent,'Join Lights');
});
test('Build Up needs a live clock and ready booth. The main button returns to the held look',async()=>{
 let starts=0,returns=0,builds=0;
 const f=fixture({
  buildUp:async()=>{builds++;return {...f.state,buildup:'mirror'};},
  resumeBuildUp:async()=>{returns++;return {...f.state,buildup:'ready'};},
  startClubNight:async()=>{starts++;return f.state;}
 });
 await Promise.resolve();
 const button=f.node('lighting-buildup');
 for(const patch of [{state:'standby'},{enabled:false},{opening:true},{disco:'active'},{bpm:null},{buildup:'unavailable'},{buildup:'idle'}]){
  f.update({...f.state,buildup:'ready',...patch});assert.equal(button.disabled,true);
 }
 f.update({...f.state,buildup:'ready',disco:'ready'});assert.equal(button.disabled,false);
 await f.click('lighting-buildup');
 assert.equal(builds,1);assert.equal(button.disabled,true);assert.equal(button.textContent,'Mirror');
 assert.match(f.node('lighting-start').textContent,/Resume/);
 assert.equal(f.node('lighting-disco').disabled,true);
 assert.equal(f.node('lighting-stop').disabled,false);
 await f.click('lighting-start');assert.equal(returns,1);assert.equal(starts,0);
 assert.equal(f.node('lighting-start').textContent,'Start Club Night');
});
test('club lighting distinguishes silent faders, stale inputs and missing track IDs',()=>{
 const f=fixture(),text=()=>f.node('lighting-detail').textContent;
 const status={...f.state,a9USB:true,a9Fresh:true,deckReadout:[
  {channel:2,player:1,fader:64,onAir:true,playing:true,identified:true},
  {channel:3,player:2,fader:0,onAir:false,playing:true,identified:false}
 ]};
 f.update(status);
 assert.match(text(),/CH 2 · Fader 50% · On air · CDJ 1 playing · ID OK/);
 assert.match(text(),/CH 3 · Fader 0% · Off air · CDJ 2 playing · ID unknown/);
 f.update({...status,a9USB:false,a9Fresh:false,deckReadout:[{channel:2,player:1,fader:null,onAir:null,playing:null}]});
 assert.match(text(),/CH 2 · Fader unknown · Air unknown · CDJ 1 unknown/);
 f.update({...status,state:'standby'});
 assert.doesNotMatch(text(),/Fader|On air|CDJ 1/);
});
test('failed operator actions remain visible across background tempo/status updates until the next action',async()=>{
 const f=fixture({startClubNight:async()=>{throw new Error('Native startup check failed');}});await Promise.resolve();await f.click('lighting-start');
 assert.match(f.node('lighting-error').textContent,/startup check failed/);f.update({...f.state,bpm:121});
 assert.match(f.node('lighting-error').textContent,/startup check failed/);assert.equal(f.node('lighting-error').style.display,'block');
 await f.click('lighting-find');assert.equal(f.node('lighting-error').style.display,'none');
});
test('Stop can interrupt a pending Start without its cancellation replacing the successful stop state',async()=>{
 let reject;const f=fixture({startClubNight:()=>new Promise((_,r)=>{reject=r;})});await Promise.resolve();
 const start=f.click('lighting-start');assert.equal(f.node('lighting-stop').disabled,false);
 await f.click('lighting-stop');reject(new Error('start_cancelled'));await start;
 assert.equal(f.node('lighting-error').style.display,'none');assert.equal(f.node('lighting-start').disabled,false);
});

test('fog button sends one action and waits for booth acknowledgement',async()=>{
 let count=0,complete;const f=fixture({fogBurst:()=>{count++;return new Promise(r=>{complete=r;});}});
 await Promise.resolve();const first=f.click('lighting-fog');await f.click('lighting-fog');
 assert.equal(count,1);assert.equal(f.node('lighting-fog').disabled,true);assert.equal(f.node('lighting-action-feedback').textContent,'');
 complete(f.state);await first;assert.match(f.node('lighting-action-feedback').textContent,/accepted/);
 f.update({...f.state,state:'standby'});assert.equal(f.node('lighting-fog').disabled,true);
});

test('Early Clean waits for booth confirmation and preserves Stop priority',async()=>{
 let finish, calls=0;
 const f=fixture({startEarlyClean:()=>{calls++;return new Promise(r=>{finish=r;});}});
 await Promise.resolve();
 const first=f.click('lighting-early-clean');await f.click('lighting-early-clean');
 assert.equal(calls,1);assert.equal(f.node('lighting-action-feedback').textContent,'');
 finish(f.state);await first;assert.match(f.node('lighting-action-feedback').textContent,/started Early Clean/);
 const pending=f.click('lighting-early-clean');await f.click('lighting-stop');finish(f.state);await pending;
 assert.equal(f.node('lighting-action-feedback').textContent,'');
 f.update({...f.state,state:'standby'});assert.equal(f.node('lighting-early-clean').disabled,true);
});
test('Disco Ball waits for confirmation, shows Start as Resume, and locks while unavailable',async()=>{
 let finish, calls=0;
 const f=fixture({discoBall:()=>{calls++;return new Promise(r=>{finish=r;});}});
 await Promise.resolve();const disco=f.node('lighting-disco'),start=f.node('lighting-start');
 for(const state of [{enabled:false},{state:'standby'},{opening:true},{disco:'unavailable'},{disco:null}]) {
   f.update({...f.state,disco:'ready',...state});assert.equal(disco.disabled,true);
 }
 f.update({...f.state,disco:'ready'});assert.equal(disco.disabled,false);
 const hold=f.click('lighting-disco');await f.click('lighting-disco');
 assert.equal(calls,1);assert.equal(disco.disabled,true);assert.equal(start.disabled,true);
 assert.equal(f.node('lighting-stop').disabled,false);assert.equal(disco.textContent,'Disco Ball');
 finish({...f.state,disco:'active'});await hold;
 assert.equal(disco.disabled,true);assert.match(disco.textContent,/On/);assert.match(start.textContent,/Resume/);
 assert.match(f.node('lighting-disco-status').textContent,/previous movement/);
 await f.click('lighting-start');assert.equal(start.textContent,'Start Club Night');
 f.update({...f.state,disco:'ready'});
 const pending=f.click('lighting-disco');await f.click('lighting-stop');finish({...f.state,disco:'active'});await pending;
 assert.equal(disco.textContent,'Disco Ball');assert.equal(start.textContent,'Start Club Night');
});
test('Main lighting row switches XT banks without any Live FX or APC session',async()=>{
 const calls=[];
 const f=fixture({
  peakTime:async()=>{calls.push('peak');return {...f.state,clubBank:'peak'};},
  bringItDown:async()=>{calls.push('first');return {...f.state,clubBank:'first'};}
 });
 await Promise.resolve();
 const p=f.node('lighting-peak'),d=f.node('lighting-downshift');
 const html=fs.readFileSync('src/renderer/index.html','utf8');
 assert.match(html,/id="lighting-build-row"[^]*?id="lighting-buildup"[^]*?id="lighting-downshift"[^]*?id="lighting-peak"[^]*?id="lighting-build-status"/);
 for(const s of [{clubBank:undefined},{clubBank:'idle'},{clubBank:'unsupported'},{enabled:false},{opening:true},{disco:'active'},{state:'standby'},{buildup:'mirror'}]){
  f.update({...f.state,clubBank:'first',...s});assert.equal(p.disabled,true);assert.equal(d.disabled,true);
 }
 f.update({...f.state,clubBank:'first',guest:true});
 assert.equal(p.disabled,false);assert.equal(d.disabled,false);assert.match(d.className,/bank-on/);
 await f.click('lighting-peak');assert.match(p.className,/bank-on/);assert.doesNotMatch(d.className,/bank-on/);
 await f.click('lighting-downshift');assert.deepEqual(calls,['peak','first']);assert.match(d.className,/bank-on/);
});
