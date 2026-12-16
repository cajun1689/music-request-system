const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {VisualsSender}=require('../dist/main/visuals-sender');
const {decodeOSCString}=require('../dist/main/lighting-protocol');
const mac='04:12:bc:de:45:67', pc='192.168.5.22', pc2='192.168.5.42';
function testBooth(t) {
  const f={time:0, sent:[], saved:[], lease:{network:{name:'en7',address:'192.168.5.11',netmask:'255.255.255.0',broadcast:'192.168.5.255',mac:'02:23:45:67:89:ab'},generation:1,track:3,bpm:124,consoleAddress:'192.168.5.90'}};
  f.neighbor=ip=>'? ('+ip+') at 4:12:bc:de:45:67 on en7 ifscope [ethernet]';
  f.lookup=f.neighbor;
  f.sender=new VisualsSender({lease:()=>f.lease,now:()=>f.time,onStatus(){},onResolved:ip=>f.saved.push(ip),
    lookup:ip=>f.lookup(ip),socketFactory(){
      const socket=new EventEmitter();
      socket.bind=(_,addr,fn)=>{f.bound=addr;fn()};
      socket.close=()=>{socket.closed=true};
      socket.send=(msg,port,ip,done)=>{assert.equal(port,9160);f.sent.push({ip,msg});done(null)};
      return socket;
    }});
  f.pump=time=>{f.time=time;f.sender.pump()};
  f.announce=(ip,suffix='')=>f.sender.onBoothBeacon(Buffer.from('FNMVIS1|'+ip+'|'+mac+suffix),ip,9160);
  f.reply=async ip=>{
    const q=f.sent.at(-1);assert.equal(q.ip,ip);assert.match(q.msg.toString(),/^FNMVISQ\|[0-9a-f]{24}$/);
    await f.announce(ip,'|'+q.msg.toString().split('|')[1]);
  };
  f.frames=()=>f.sent.filter(x=>x.msg[0]===47).map(x=>({ip:x.ip,values:decodeOSCString(x.msg,'/fnm/dj').split('|')}));
  t.after(()=>f.sender.stop());
  return f;
}
test('verified receiver moves to new IP, no output until reply and first new packet is a baseline',async t=>{
  const f=testBooth(t);
  f.sender.start('',mac);assert.equal(f.sent.length,0);
  await f.announce(pc);await f.announce(pc,'|'+ '0'.repeat(24));f.pump(55);assert.deepEqual(f.frames(),[]);
  await f.reply(pc);f.pump(100);assert.equal(f.sender.getStatus().state,'sending');assert.deepEqual(f.saved,[pc]);
  f.lease.track++;f.pump(200);
  const old=f.frames();assert.equal(old.length,2);assert.equal(old[0].values[1],old[1].values[1]);
  f.pump(7200);assert.equal(f.sender.getStatus().state,'waiting');assert.equal(f.frames().length,2);
  f.pump(8300);await f.announce(pc2);await f.reply(pc2);f.pump(8350);
  const next=f.frames().at(-1);assert.equal(next.ip,pc2);assert.notEqual(next.values[1],old[1].values[1]);
  assert.equal(next.values[2],'1');assert.equal(next.values[3],'4');assert.deepEqual(f.saved,[pc,pc2]);
});
test('new local DHCP lease rechecks identity, stale replies and stopped output cannot rearm',async t=>{
  const f=testBooth(t);f.sender.start(pc,mac);
  const old=f.sent[0];await f.reply(pc);f.pump(100);
  f.lease.network.address='192.168.5.91';f.lease.generation++;f.pump(200);
  assert.equal(f.bound,'192.168.5.91');assert.equal(f.sender.getStatus().state,'waiting');
  await f.announce(pc,'|'+old.msg.toString().split('|')[1]);f.pump(300);assert.equal(f.frames().length,1);
  await f.reply(pc);f.pump(400);assert.equal(f.frames().length,2);
  const before=f.sent.length;f.sender.stop();await f.announce(pc);f.pump(9000);assert.equal(f.sent.length,before);
});
test('cached IP reassignment and delayed lookup after ownership loss never enable output',async t=>{
  const f=testBooth(t);f.lookup=()=>'';f.sender.start(pc,mac);await f.reply(pc);f.pump(1100);
  assert.deepEqual(f.saved,[]);assert.deepEqual(f.frames(),[]);
  let resolve; f.lookup=()=>new Promise(r=>resolve=r);
  await f.announce(pc);const done=f.reply(pc);f.lease=null;resolve(f.neighbor(pc));await done;f.pump(1800);
  assert.deepEqual(f.saved,[]);assert.deepEqual(f.frames(),[]);
});
