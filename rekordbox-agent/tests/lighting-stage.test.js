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
test("Stage panel with a mock USB controller lights the right notes and sends cancel on unplug",async()=>{
 const vm=require('node:vm');
 const el=()=>({textContent:"",checked:false,dataset:{},style:{setProperty(){}},setAttribute(){},children:[],classList:{toggle(){}},appendChild(x){this.children.push(x);},append(...args){this.firstChild=args[0];this.children.push(...args);}});
 const ids=new Map(),node=id=>{if(!ids.has(id))ids.set(id,el());return ids.get(id);};
 const leds=[],commands=[];
 const device={name:'APC40 mkII',state:'connected',open:async()=>{},close:async()=>{}};
 const out={...device,send:bytes=>leds.push(bytes)};
 const ports={inputs:new Map([['wrong',{...device,name:'DJM-A9'}],['apc',device]]),outputs:new Map([['apc',out]])};
 let receive;
 const stageAPI={listen:f=>receive=f,action:async op=>{commands.push(op);return true;},midi:async()=>{}};
 const app={window:{addEventListener(){},stageAPI,APCStage:grid,LiveSurface:surface},navigator:{requestMIDIAccess:async opts=>{assert.equal(opts.sysex,false);return ports;}},
   document:{body:el(),createElement:el,createTextNode:x=>x,getElementById:node},performance,setTimeout,clearTimeout};
 vm.runInNewContext(fs.readFileSync('src/renderer/stage.js','utf8'),app);
 assert.equal(node("pads").children.length,40);
 const extra=node("extra").children;
 assert.equal(extra.length,4);
 assert.equal(new Set([...node("pads").children,...extra].map(e=>e.dataset.op).filter(op=>op.startsWith("look"))).size,12);
 for(const e of extra)e.onclick();
 assert.equal(commands.length,0);await node('midi').onclick();
 assert.equal(node('midi').textContent,"Disconnect APC");
 node('led').checked=true;node('led').onchange();assert.equal(leds.length,40);
 const pad=(note,down=true)=>device.onmidimessage({data:[down?144:128,note,down?127:0]});
 const tap=n=>{pad(n);pad(n,false)};
 tap(35);tap(27);tap(9);tap(12);tap(14);assert.equal(commands.length,0);
 assert.deepEqual(leds.slice(-40).filter(c=>c[2]===3).map(c=>c[1]).sort((a,b)=>a-b),[9,12,14,27,35]);
 receive({state:'linked',status:'joined',rate:2,live:'4,HOLD,0,0,0,0,0,0,120'});
 for(const e of extra)e.onclick();
 assert.deepEqual(commands.splice(0),['look7','look8','look9','look10']);
 tap(3);tap(4);tap(5);tap(7);tap(7);tap(0);node("tap").checked=true;tap(0);tap(0);
 device.onmidimessage({data:[176,48,127]});device.onmidimessage({data:[176,49,127]});
 assert.deepEqual(commands,['rise','impact','resume','blast','blast','down','up','blacktap','blacktap','rate4']);
 receive({state:'linked',status:'ok',live:'9,BUILD,0,0,0,0,0,0,120'});
 assert.equal(leds.slice(-40).find(c=>c[1]===3)[2],3);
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
 device.state="disconnected" ;ports.onstatechange();
 assert.equal(commands.at(-1),'cancel');assert.equal(node('midi').textContent,'Connect APC40');
 assert.equal(device.onmidimessage,null);assert.equal(node('led').checked,false);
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
