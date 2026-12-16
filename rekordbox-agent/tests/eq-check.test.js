const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const {EQCheck} = require('../dist/main/eq-check');
const empty = [-1,-1,-1,-1,-1,-1];
function fixture(t) {
  const f={events:[],children:[],busy:false};
  f.meter=new EQCheck({
    busy:()=>f.busy,helperPath:'/fixture/receiver',onStatus:s=>f.events.push(s),
    launch(path,args){
      assert.equal(path,'/fixture/receiver');
      assert.deepEqual(args,['--eq-check']);
      const proc=new EventEmitter();
      proc.stdout=new PassThrough();
      proc.kill=()=>{proc.killed=true;};
      proc.msg=data=>proc.stdout.write(JSON.stringify(data)+'\n');
      f.children.push(proc);
      return proc;
    }
  });
  t.after(()=>f.meter.stop());
  return f;
}
test('A9 monitor accepts six USB EQ controls without on-air gates and clears on disconnect',async t=>{
  const f=fixture(t);
  f.meter.start(); f.meter.start();
  assert.equal(f.children.length,1);
  const p=f.children[0];
  const rows = [9,8,7,21,15,14].map((key,i)=>[0xbf,key,10+i]);
  p.msg({type:'a9',messages:rows});
  assert.deepEqual(f.meter.getStatus().values,empty);
  p.msg({type:'usb',connected:true,sources:1,changed:true});
  p.msg({type:'a9',messages:[...rows,[144,9,111],[176,8,128],[176,7,-1],[176,21,1.5],[176,15,null],[176,11,75]]});
  await new Promise(r=>setTimeout(r,85));
  assert.deepEqual(f.events.at(-1).values,[10,11,12,13,14,15]);
  p.msg({type:'usb',connected:false,sources:0,changed:true});
  assert.deepEqual(f.meter.getStatus().values,empty);
  p.msg({type:'usb',connected:true,sources:2,changed:true});
  assert.equal(f.meter.getStatus().connected,false);
  p.msg({type:'usb',connected:true,sources:1,changed:true});
  p.msg({type:'a9',messages:rows.map(([s,k])=>[s,k,64])});
  assert.deepEqual(f.meter.getStatus().values,Array(6).fill(64));
  assert.equal(f.meter.stop().running,false);assert.equal(p.killed,true);
});
test('USB monitor refuses a competing connector and ignores retired processes',t=>{
  const f=fixture(t);
  f.busy=true;assert.throws(()=>f.meter.start(),/connectors/);
  assert.equal(f.children.length,0);
  f.busy=false;f.meter.start();f.meter.stop();f.meter.start();
  f.children[0].emit('exit',1);
  f.children[0].msg({type:'usb',connected:true,sources:1});
  assert.equal(f.meter.getStatus().running,true);
  assert.equal(f.meter.getStatus().connected,false);
  f.children[1].emit('error',new Error('unavailable'));
  assert.equal(f.meter.getStatus().running,false);
});
