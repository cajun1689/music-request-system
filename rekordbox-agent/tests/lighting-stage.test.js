const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs');
const {validAction}=require('../dist/main/stage');
const grid=require('../src/renderer/stage-map');
const ip="10.10.1.71";
test("Only APC40 mkII, channel one, handles pad release, velocity zero and held repeats",()=>{
 for(const name of ["APC40 mkII","Akai APC40 mkII","APC40 mkII MIDI 1"])assert.ok(grid.isAPC(name));
 for(const name of ["Serato","APC40","APC mini","APC40 mkII virtual loopback","DJM-A9",null])assert.ok(!grid.isAPC(name));
 const received=[],d=grid.decoder((...a)=>received.push(a));
 for(const bytes of [[0x91,0,127],[0xb0,7,8],[0x90,0,127],[0x90,0,100],[0x90,0,0],[0x80,0,0],[0x90,7,1],[0x80,7,127],[0x90,42,127]])d.input(bytes);
 assert.deepEqual(received,[['down',true],['down',false],['blast',true],['blast',false]]);
 assert.equal(grid.byOp.get("look1").note,32);assert.equal(grid.byOp.get("look12").note,39);
 assert.equal(grid.byOp.size,40);
 for(const p of grid.pads.filter(Boolean)){
  assert.ok(validAction(p.op));
  d.input([0x90,p.note,126]);d.input([0x80,p.note,0]);assert.deepEqual(received.slice(-2),[[p.op,true],[p.op,false]]);
 }
});
test("Track knobs change four rates and six groups once per band, never a fader",()=>{
 const actions=[],d=grid.decoder(op=>actions.push(op));
 for(const cc of [7,16,48,49,50,51])for(let i=0;i<128;i++)d.input([176,cc,i]);
 assert.deepEqual(actions,["rate1","rate2","rate3","rate4","zone1","zone2","zone3","zone4","zone5","zone6"]);
 d.clear();d.input([176,49,127]);assert.equal(actions.length,11);
});
test("Closed command list excludes stop, fog, master changes, arbitrary strings and stale codes",()=>{
 for(const x of ['fog','Stop','arm','master','load','flash;Go','pulse\n','look0','look13','zone7','rate5',{},null])assert.ok(!validAction(x));
});
const surface=require('../src/renderer/stage-live');
test("Front row is immediately playable, second row up is all toggles",()=>{
 assert.deepEqual(grid.pads.slice(-8).map(x=>x.op),['down','base','thin','rise','impact','resume','single','blast']);
 assert.deepEqual(grid.pads.slice(-16,-8).map(x=>x.op),['orbit','snake','rails','backbeat','kick','runner','echo','edgeoff']);
 for(const p of grid.pads.filter(x=>x.op.startsWith('ink')||x.note>=8&&x.note<16)){
  const m=surface.model(()=>{});m.apply('look4');m.apply(p.op);assert.ok(m.active(p.op));
  m.apply(p.op);assert.ok(!m.active(p.op));assert.ok(m.active('look4'));m.reset();
 }
});
test("Rehearsal restores exactly after a build, cut and return",()=>{
 const m=surface.model(()=>{});try{
  for(const name of ['look4','snake','kick','ink16','echo'])m.apply(name);
  const snapshot={...m.get()};m.apply('rise');assert.ok(m.active('rise'));assert.ok(!m.active('echo'));
  assert.equal(m.apply('ink18'),false);m.apply('impact');assert.ok(m.active('impact'));m.apply('resume');
  assert.deepEqual(m.get(),snapshot);
  for(const name of ['thin','rise','impact']){m.apply(name);m.apply(name);assert.deepEqual(m.get(),snapshot);}
  m.apply('base');assert.ok(!m.active('snake'));assert.ok(m.active('look4'));
 }finally{m.reset();}
});
test("Recorded native MA states drive the right LED highlights and restore the exact mix",()=>{
 const m=surface.model(()=>{});
 m.sync('4,HOLD,7,10,16,8,0,0,120');
 for(const p of ['look4','snake','kick','ink16','echo'])assert.ok(m.active(p),p);
 assert.equal(grid.pads.filter(x=>m.active(x.op)).length,5);
 m.sync('9,BUILD,0,0,0,0,0,0,120');assert.ok(m.active('rise'));
 m.sync('10,DROP,0,0,0,0,0,0,120');assert.ok(m.active('impact'));
 m.sync('8,BREAKDOWN,0,0,0,0,1,0,120');assert.ok(m.active('thin')&&m.active('down'));
 m.sync('4,HOLD,7,10,16,8,0,1,120');assert.ok(m.active('blast'));m.reset();
});
test("Stage touch controls coexist with the two Mini lighting holds and ignore the stage APC40",async()=>{
 const vm=require('node:vm');
 const el=()=>({textContent:"",checked:false,dataset:{},style:{setProperty(){}},setAttribute(){},children:[],classList:{toggle(k,v){this[k]=v;}},appendChild(x){this.children.push(x);},append(...args){this.firstChild=args[0];this.children.push(...args);}});
 const ids=new Map(),node=id=>{if(!ids.has(id))ids.set(id,el());return ids.get(id);};
 const commands=[],listeners={};
 const device={type:"input",name:'APC MINI',state:'connected',open:async()=>{},close:async()=>{}};
 const retired={...device,name:"APC40 mkII",open:async()=>assert.fail("stage APC40 accessed")};
 const ports={inputs:new Map([['wrong',{...device,name:'DJM-A9'}],['retired',retired],['mini',device]]),get outputs(){assert.fail("output access");}};
 let receive;
 const stageAPI={listen:f=>receive=f,action:async op=>{commands.push(op);return true;},midi:async()=>{}};
 const app={window:{addEventListener(n,f){(listeners[n]??=[]).push(f);},stageAPI,APCStage:grid,LiveSurface:surface},navigator:{requestMIDIAccess:async opts=>{assert.equal(opts.sysex,false);return ports;}},
   document:{body:el(),createElement:el,createTextNode:x=>x,getElementById:node},performance,setTimeout,clearTimeout};
 vm.createContext(app);
 for(const script of ["mini-input","stage-mini","stage"])vm.runInContext(fs.readFileSync("src/renderer/"+script+".js","utf8"),app);
 assert.equal(device.onmidimessage,undefined);

 assert.equal(node("pads").children.length,40);
 const extra=node("extra").children;
 assert.equal(extra.length,4);
 assert.equal(new Set([...node("pads").children,...extra].map(e=>e.dataset.op).filter(op=>op.startsWith("look"))).size,12);
 for(const e of extra)e.onclick();
 assert.equal(commands.length,0);await node('midi').onclick();
 assert.equal(node('midi').textContent,"Disconnect Mini");
 assert.equal(retired.onmidimessage,undefined);
 const pad=(note,down=true)=>device.onmidimessage({data:[down?144:128,note,down?127:0]});
 const tap=n=>{
   const target=node("pads").children.find(el=>el.dataset.op===grid.pads.find(p=>p.note===n).op);
   if(n!==0)return target.onclick();
   target.onkeydown({key:"Enter",preventDefault(){}});
   target.onkeyup({key:"Enter"});
 };
 tap(35);tap(27);tap(9);tap(12);tap(14);assert.equal(commands.length,0);
 assert.deepEqual(grid.pads.filter(p=>node("pads").children.find(el=>el.dataset.op===p.op).classList.chosen).map(p=>p.note).sort((a,b)=>a-b),[9,12,14,27,35]);
 receive({state:'linked',status:'joined',rate:2,live:'4,HOLD,0,0,0,0,0,0,120'});
 for(const e of extra)e.onclick();
 assert.deepEqual(commands.splice(0),['look7','look8','look9','look10']);
 for(let n=0;n<128;n++){
   pad(n);
   for(const id of [56,57,58])assert.equal(!!node("mini"+id).classList.held,n===id);
   pad(n,false);
 }
 pad(56);pad(57);pad(58);for(const f of listeners.blur)f();
 for(const id of [56,57,58])assert.equal(node("mini"+id).classList.held,false);
 assert.deepEqual(commands,[]);
 tap(3);tap(4);tap(5);tap(7);tap(7);tap(0);node("tap").checked=true;tap(0);tap(0);
 device.onmidimessage({data:[176,48,127]});device.onmidimessage({data:[176,49,127]});
 node('rates').children[3].onclick();
 assert.deepEqual(commands,['rise','impact','resume','blast','blast','down','up','blacktap','blacktap','rate4']);
 receive({state:'linked',status:'ok',live:'9,BUILD,0,0,0,0,0,0,120'});
 assert.equal(node("pads").children.find(el=>el.dataset.op==="rise").classList.chosen,true);
 receive({state:'linked',status:'ok',live:'1,TRACKS,0,0,0,0,0,0,120'});
 assert.equal(node('peak').disabled,true);
 receive({state:'linked',action:'bankinfo',status:'banks',live:'1,TRACKS,0,0,0,0,0,0,120'});
 assert.equal(node('peak').disabled,false);
 node('peak').onclick();
 receive({state:'linked',status:'sent',action:'peak',live:'13,TRACKS,0,0,0,0,0,0,120'});
 assert.match(node('now').textContent,/Jetstream/);
 tap(32);extra[3].onclick();node('downshift').onclick();
 assert.deepEqual(commands.slice(-4),['peak','high1','high10','downshift']);
 receive({state:'linked',status:'sent',action:'downshift',live:'1,TRACKS,0,0,0,0,0,0,120'});
 assert.match(node('now').textContent,/Afterglow/);
 assert.ok(commands.includes('minfo'));
 receive({state:'linked',action:'minfo',status:'miniok'});
 commands.length=0;
 for (let n=0;n<128;n++) {pad(n);pad(n);pad(n,false);}
 assert.deepEqual(commands.splice(0),['mwhite','mend','mblack','mend']);
 pad(7);pad(0);pad(7,false);pad(0,false);
 assert.deepEqual(commands.splice(0),['mblack','mend']);
 pad(0);pad(56);pad(56,false);
 await new Promise(r=>setTimeout(r,280));
 for(const f of listeners.blur)f();
 assert.deepEqual(commands.splice(0),['mwhite','mkeep','mend']);
 pad(0,false);
 const last=commands.slice(),oldCallback=device.onmidimessage;
 pad(56);device.state="disconnected";ports.onstatechange();
 assert.equal(node("mini56").classList.held,false);
 assert.equal(node('midi').textContent,'Check APC Mini');
 assert.equal(device.onmidimessage,null);
 oldCallback({data:[144,56,127]});
 assert.equal(node("mini56").classList.held,false);
 await node('midi').onclick();
 assert.equal(retired.onmidimessage,undefined);
 assert.match(node('miniStatus').textContent,/one original/);
 assert.deepEqual(commands,last);
});
test("Only original APC Mini notes 56–58 have dry addresses, no faders or MK2",()=>{
 const mini=require("../src/renderer/mini-input");
 const port=name=>({type:"input",state:"connected",name});
 for (const name of ["APC MINI","Akai Professional APC mini","APC mini MIDI 1"])assert.ok(mini.matches(port(name)));
 for (const name of ["APC mini mk2","APC40 mkII","APC MINI virtual","DJM-A9"])assert.ok(!mini.matches(port(name)));
 assert.equal(mini.matches({...port("APC MINI"),type:"output"}),false);
 let state=[];
 const d=mini.input(held=>state=held.flatMap(p=>p.addresses));
 for(let status=128;status<240;status++)for(let note=0;note<128;note++){
   d.message([status,note,127]);
   assert.deepEqual(state,status===144?({56:[381],57:[382],58:[383]}[note]||[]):[]);
   d.message([144,note,0]);assert.deepEqual(state,[]);
 }
 d.message([144,56,1]);d.message([144,56,1]);d.message([144,57,2]);d.message([144,58,3]);
 assert.deepEqual(state,[381,382,383]);d.message([128,56,45]);assert.deepEqual(state,[382,383]);
 d.clear();assert.deepEqual(state,[]);
 for(const name of ["co2","co2_381","381","mini56"])assert.ok(!validAction(name));
});
test("Opening bank plays once, Peak wraps to 13, and downshift returns without a white intro",()=>{
 const m=surface.model(()=>{});
 try {
  assert.equal(grid.peakLooks.length,12);
  assert.equal(new Set(grid.peakLooks).size,12);
  for(const key of ["downshift","peak","bankinfo","high1","high12"])assert.ok(validAction(key));
  for(const key of ["high0","high13","high01","peak ","downshift;stop","high-1"])assert.equal(validAction(key),false);
  m.apply('downshift');
  for(let i=1;i<=24;i++){assert.equal(m.get().look,i);m.apply('next');}
  assert.equal(m.get().look,13);
  m.apply('high12');m.apply('rise');m.apply('resume');assert.equal(m.get().look,24);
  m.apply('downshift');assert.equal(m.get().look,1);
  m.apply('peak');assert.equal(m.get().look,13);
  m.sync('19,TRACKS,0,0,0,0,0,0,115');assert.equal(m.get().look,19);assert.ok(m.active('look7'));
 }finally{m.reset();}
});
