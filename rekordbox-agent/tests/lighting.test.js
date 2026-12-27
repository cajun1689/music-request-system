const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const os = require('node:os');
const { LightingDJState, parseCDJStatus, parseA9Channels, parseDJBeat, buildDJAnnouncement } = require('../dist/main/lighting-djlink');
const { privateIPv4, lightingCommand, oscString, decodeOSCString, parseLightingReply } = require('../dist/main/lighting-protocol');
const { PlayedHistory, LightingSeratoReader } = require('../dist/main/lighting-serato');
const { LightingController } = require('../dist/main/lighting-controller');
const { LightingConnectors } = require('../dist/main/lighting-connectors');
function status(player, id, flags=64, state=3) { const b=Buffer.alloc(212);b.write('Qspt1WmJOL');b[10]=10;b.write('CDJ-3000X',11);b[33]=player;b[40]=player;b[41]=2;b[42]=1;b.writeUInt32BE(id,44);b[123]=state;b[137]=flags;return b; }
function channels(...values) { const b=Buffer.alloc(45);b.write('Qspt1WmJOL');b[10]=3;b.write('DJM-A9',11);values.forEach(n=>b[35+n]=1);return b; }
function beat(player,bpm) { const b=Buffer.alloc(96);b.write('Qspt1WmJOL');b[10]=40;b.write('CDJ-3000X',11);b[33]=player;b.writeUInt32BE(1048576,84);b.writeUInt16BE(bpm*100,90);return b; }
test('fixed protocol rejects command injection, public hosts and malformed replies',()=>{
 const id='a'.repeat(32), nonce='b'.repeat(32);
 assert.match(lightingCommand('track',id,nonce,'10.10.1.72',"DJ's laptop",'cdj'), /DJ s laptop|DJs laptop/);
 for(const address of ['8.8.8.8','127.0.0.1','10.0.0.999','010.0.0.1']) assert.equal(privateIPv4(address),false);
 assert.throws(()=>lightingCommand('track',id,nonce,'10.0.0.1','DJ',"cdj'; Off Sequence Thru"));
 assert.throws(()=>lightingCommand('start',id,nonce,'10.0.0.1','DJ','unexpected'));
 assert.match(lightingCommand('hello',id,nonce,'10.0.0.1','DJ','disco'), /\|disco'$/);
 assert.equal(lightingCommand('disco',id,nonce,'10.0.0.1','DJ'), `Plugin 930 'disco|${id}|${nonce}|10.0.0.1|DJ|-'`);
 assert.throws(()=>lightingCommand('disco',id,nonce,'10.0.0.1','DJ','start'));
 assert.throws(()=>lightingCommand('hello',id,nonce,'10.0.0.1','DJ',"disco'; Go+"));
 assert.throws(()=>lightingCommand('tempo',id,nonce,'10.0.0.1','DJ','226'));
 const value=['djbridge1',nonce,'hello','gaslight-club-v1','Gaslight_Club_Live','CWXT-E9A9VF8LTU','-','-',0,1,1,1,0].join('|');
 const packet=Buffer.concat([oscString('/djbridge/status'),oscString(',s'),oscString(value)]);
 assert.equal(parseLightingReply(packet).nonce,nonce);
 assert.equal(parseLightingReply(Buffer.concat([oscString('/djbridge/status'),oscString(',s'),oscString(value.replace('CWXT-E9A9VF8LTU','OTHER-BOOTH'))])),null);
 assert.equal(parseLightingReply(Buffer.concat([packet,Buffer.from([1])])),null);
 for(let i=0;i<packet.length;i++) assert.equal(parseLightingReply(packet.subarray(0,i)),null);
});
test('A9 channel mapping corrects both misleading CDJ on-air flags and waits for the mix',()=>{
 const s=new LightingDJState();s.updateChannels(channels(2),0);
 assert.equal(s.updateDeck(status(1,10,64),0),null);
 assert.equal(s.updateDeck(status(1,11,64),10),null);
 s.updateChannels(channels(2),2000);
 assert.equal(s.updateDeck(status(1,11,64),2009),null);
 assert.equal(s.updateDeck(status(1,11,64),2010).mixerChannel,2);
 assert.equal(s.updateDeck(status(1,11,64),2200),null);
 assert.equal(s.updateDeck(status(2,20,72),0),null);
 assert.equal(s.updateDeck(status(2,21,72),100),null);
 assert.equal(s.updateDeck(status(2,21,72),2500),null);
 s.updateChannels(channels(3),3000);
 assert.equal(s.updateDeck(status(2,21,72),3000),null);
 s.updateChannels(channels(3),5000);
 assert.equal(s.updateDeck(status(2,21,72),5000).player,2);
 assert.equal(s.updateDeck(status(2,21,72,5),5100),null);
 assert.equal(s.updateDeck(status(2,21,72),5200),null);
 assert.equal(parseCDJStatus(status(2,22,72,7)).playing,false);
});
test('brief unknown CDJ identities never retrigger steady playback on either deck',()=>{
 const s=new LightingDJState();
 for(let t=0;t<300000;t+=100) {
  s.updateChannels(channels(2,3),t);
  for(const player of [1,2]) {
   const packet=status(player,100+player);
   if(t%10000===5000 && player===1+Math.floor(t/10000)%2) {
    if(player===1) packet.writeUInt32BE(0,44);
    else { packet[41]=19; packet[42]=8; } // Unknown slot/type during CDJ-3000X playback.
   }
   assert.equal(s.updateDeck(packet,t),null);
  }
 }
});
test('missing CDJ identity cancels pending confirmation without losing the last audible track',()=>{
 const s=new LightingDJState();
 function play(t,packet,air=true) {
  s.updateChannels(air?channels(2):channels(),t);
  return s.updateDeck(packet,t);
 }
 assert.equal(play(0,status(1,10)),null);
 assert.equal(play(100,status(1,11)),null);
 assert.equal(play(1900,status(1,0)),null);
 assert.equal(play(2100,status(1,11)),null);
 assert.equal(play(4099,status(1,11)),null);
 assert.equal(play(4100,status(1,11)).identity,'1:2:1:11');
 assert.equal(play(4200,status(1,0,0,5),false),null);
 assert.equal(play(4300,status(1,11)),null);
 assert.equal(play(6300,status(1,11)),null);
 const empty=status(1,0,0,0); empty.fill(0,40,43);
 assert.equal(play(6400,empty,false),null);
 assert.equal(play(6500,status(1,11),false),null);
 assert.equal(play(8600,status(1,11)),null);
 assert.equal(play(10600,status(1,11)).identity,'1:2:1:11');
});
test('muted startup is armed; stale A9 blocks events and tempo follows the audible deck',()=>{
 const s=new LightingDJState();s.updateChannels(channels(3),0);s.updateDeck(status(1,10),0);
 s.updateChannels(channels(2),100);s.updateDeck(status(1,10),100);
 assert.equal(s.updateDeck(status(1,10),2100).player,1);
 s.updateBeat(beat(1,128),2100);assert.equal(s.tempo(2100),128);
 assert.equal(s.tempo(4000),null);
 s.updateDeck(status(1,11),4100);assert.equal(s.updateDeck(status(1,11),7000),null);
 assert.equal(parseA9Channels(Buffer.alloc(45)),null);assert.equal(parseDJBeat(Buffer.alloc(96)),null);
 const p=buildDJAnnouncement('10.10.1.72','76:17:dc:69:c9:ff',7);assert.equal(p.length,54);assert.equal(p[36],7);
 assert.throws(()=>buildDJAnnouncement('10.0.0.1','00:00:00:00:00:00',2));
});
test('played-history transitions survive new sessions without replaying startup history',()=>{
 const p=new PlayedHistory();assert.equal(p.update(1,[{id:1,played:1},{id:2,played:0}]),false);
 assert.equal(p.update(1,[{id:1,played:1},{id:2,played:1}]),true);
 assert.equal(p.update(1,[{id:2,played:1}]),false);
 assert.equal(p.update(2,[{id:3,played:1}]),true);
 assert.equal(p.update(2,[{id:3,played:1}]),false);
 assert.equal(p.update(2,[{id:5,played:0},{id:4,played:1},{id:3,played:1}]),true);
 assert.equal(p.changedTrackId(),4); // A newer cue/load must not replace the actual played event.
});
test('Serato legacy fallback is awaited and closes without polling on its own',async()=>{
 let event=0, calls=0;const tracks=[{artist:'A',title:'One'},{artist:'B',title:'Two'},{artist:'B',title:'Two'}];
 const reader=new LightingSeratoReader(()=>event++,async()=>tracks[Math.min(calls++,2)],'/nonexistent-serato-file');
 await reader.poll();await reader.poll();await reader.poll();assert.equal(event,1);reader.close();assert.equal(calls,3);
});
test('a missing bundled receiver leaves no connectors running',async()=>{
 const connectors=new LightingConnectors({helperPath:'/nonexistent-dj-bridge-receiver',onTempo:()=>{},onTrack:()=>{},onStatus:()=>{}});
 await assert.rejects(()=>connectors.start({name:'test',address:'10.0.0.1',broadcast:'10.255.255.255',netmask:'255.0.0.0',mac:'00:11:22:33:44:55'}),/receiver is missing/);
 assert.equal(connectors.running,false);assert.equal(connectors.child,null);assert.equal(connectors.sockets.length,0);assert.equal(connectors.timers.length,0);assert.equal(connectors.retries.size,0);
});
const local=Object.values(os.networkInterfaces()).flat().find(r=>r&&r.family==='IPv4'&&!r.internal&&privateIPv4(r.address));
test('two bridges discover, hand off, start only with ownership, and close every listener',{skip:!local},async(t)=>{
 const server=dgram.createSocket('udp4');await new Promise(r=>server.bind(0,local.address,r));t.after(()=>server.close());
 let owner='',label='-',started=0,opening=false;let baseline='first-song';const commands=[];
 server.on('message',(data,info)=>{
  const cmd=decodeOSCString(data,'/gma3/cmd');if(!cmd)return;commands.push(cmd);
  const [op,who,nonce,ip,name]=cmd.match(/^Plugin 930 '(.*)'$/)[1].split('|');let result=op;
  if(op==='claim') {if(owner&&owner!==who)result='busy';else {owner=who;label=name;result='claimed';}}
  if(op==='heartbeat'&&owner!==who)result='not_owner';
  if(op==='release'&&owner===who){owner='';label='-';result='released';}
  if(op==='start'){if(owner===who){started++;opening=true;result='started';}else result='not_owner';}
  if(op==='track'&&owner===who) opening=false;
  const value=['djbridge1',nonce,result,'gaslight-club-v1','Gaslight_Club_Live','CWXT-E9A9VF8LTU',owner||'-',label,owner?12:0,1,1,1,opening?1:0].join('|');
  server.send(Buffer.concat([oscString('/djbridge/status'),oscString(',s'),oscString(value)]),info.port,info.address);
 });
 const network={name:'test',address:local.address,broadcast:local.address,netmask:local.netmask,mac:local.mac};
 function make(){const calls={start:0,stop:0};const c=new LightingController({replyPort:0,commandPort:server.address().port,networkInterfaces:()=>[network],onStatus:()=>{},connectors:{start:async()=>calls.start++,stop:async()=>calls.stop++,currentTrackKey:()=>baseline}});return {c,calls};}
 const a=make(),b=make();t.after(async()=>{await a.c.disable();await b.c.disable();});
 await a.c.find();assert.equal(a.calls.start,0);assert.equal(a.c.getStatus().enabled,false);assert.equal(a.c.socket,null);
 await a.c.enable();assert.equal(a.c.getStatus().state,'ready');assert.equal(a.calls.start,1);assert.equal(started,0);
 await b.c.enable();assert.equal(b.c.getStatus().state,'standby');assert.equal(b.calls.start,0);await assert.rejects(()=>b.c.startClub());
 await a.c.startClub();assert.equal(started,1);assert.equal(a.c.getStatus().opening,true);
 a.c.track('cdj','First song','first-song');await new Promise(r=>setTimeout(r,10));assert.equal(commands.filter(c=>c.includes("'track|")).length,0);
 a.c.track('cdj','Second song','second-song');await new Promise(r=>setTimeout(r,10));assert.equal(commands.filter(c=>c.includes("'track|")).length,1);assert.equal(a.c.getStatus().opening,false);
 // With no track playing at startup, the first event anchors the opening; only the second leaves it.
 baseline=null;await a.c.startClub();a.c.lastTrackAt=-Infinity;a.c.track('serato','First after silence','one');await new Promise(r=>setTimeout(r,10));assert.equal(a.c.getStatus().opening,true);
 a.c.track('serato','Second after silence','two');await new Promise(r=>setTimeout(r,10));assert.equal(a.c.getStatus().opening,false);
 await a.c.disable();assert.equal(a.calls.stop,1);assert.equal(a.c.socket,null);assert.equal(a.c.pending.size,0);
 await b.c.migrated();assert.equal(b.c.getStatus().state,'ready');assert.equal(b.calls.start,1);
 await b.c.disable();assert.equal(b.calls.stop,1);assert.equal(owner,'');assert.equal(b.c.interval,null);
 assert.ok(commands.every(c=>c.startsWith('Plugin 930 ')));
});
test('failed discovery remains off and releases its temporary UDP socket',{skip:!local},async()=>{
 const network={name:'test',address:local.address,broadcast:local.address,netmask:local.netmask,mac:local.mac};
 const c=new LightingController({replyPort:0,commandPort:9,requestTimeoutMs:30,networkInterfaces:()=>[network],onStatus:()=>{},connectors:{start:async()=>assert.fail(),stop:async()=>{}}});
 await assert.rejects(()=>c.find());assert.equal(c.socket,null);assert.equal(c.pending.size,0);assert.equal(c.getStatus().enabled,false);
});
test('Stop and White borrow a lease while off, never start music listeners, and release on success or error',{skip:!local},async(t)=>{
 const server=dgram.createSocket('udp4');await new Promise(r=>server.bind(0,local.address,r));t.after(()=>server.close());
 let owner='',fail=false;const ops=[];
 server.on('message',(data,info)=>{
  const cmd=decodeOSCString(data,'/gma3/cmd');if(!cmd)return;
  const [op,who,nonce]=cmd.match(/^Plugin 930 '(.*)'$/)[1].split('|');ops.push(op);let result=op;
  if(op==='claim'){if(owner&&owner!==who)result='busy';else{owner=who;result='claimed';}}
  if(op==='stop')result=fail?'stop_check_failed':'stopped';if(op==='white')result='white';
  if(op==='release'){owner='';result='released';}
  const value=['djbridge1',nonce,result,'gaslight-club-v1','Gaslight_Club_Live','CWXT-E9A9VF8LTU',owner||'-',owner?'Test DJ':'-',owner?12:0,1,0,0,0].join('|');
  server.send(Buffer.concat([oscString('/djbridge/status'),oscString(',s'),oscString(value)]),info.port,info.address);
 });
 let starts=0;const network={name:'test',address:local.address,broadcast:local.address,netmask:local.netmask,mac:local.mac};
 const c=new LightingController({replyPort:0,commandPort:server.address().port,networkInterfaces:()=>[network],onStatus:()=>{},connectors:{start:async()=>starts++,stop:async()=>{}}});t.after(()=>c.disable());
 for(const op of ['stop','white']){await c.control(op);assert.equal(c.getStatus().enabled,false);assert.equal(c.socket,null);assert.equal(c.pending.size,0);assert.equal(owner,'');}
 assert.equal(starts,0);assert.ok(ops.includes('stop')&&ops.includes('white'));
 fail=true;await assert.rejects(()=>c.control('stop'),/stop_check_failed/);assert.equal(owner,'');assert.equal(c.socket,null);
 owner='f'.repeat(32);const n=ops.filter(x=>x==='stop').length;await assert.rejects(()=>c.control('stop'),/Another DJ/);assert.equal(ops.filter(x=>x==='stop').length,n);assert.equal(c.socket,null);
});
test('discovery chooses the actual MA subnet even when a virtual-adapter nonce replies first',{skip:!local},async(t)=>{
 const server=dgram.createSocket('udp4');await new Promise(r=>server.bind(0,local.address,r));t.after(()=>server.close());
 const replies=[];let owner='';
 server.on('message',(data,info)=>{
  const cmd=decodeOSCString(data,'/gma3/cmd');if(!cmd)return;
  const [op,who,nonce,ip]=cmd.match(/^Plugin 930 '(.*)'$/)[1].split('|');let result=op;
  if(op==='claim'){owner=who;result='claimed';replies.push(ip);}
  if(op==='release'){owner='';result='released';}
  const value=['djbridge1',nonce,result,'gaslight-club-v1','Gaslight_Club_Live','CWXT-E9A9VF8LTU',owner||'-',owner?'DJ':'-',owner?12:0,1,0,0,0].join('|');
  server.send(Buffer.concat([oscString('/djbridge/status'),oscString(',s'),oscString(value)]),info.port,info.address);
 });
 const physical={name:'club',address:local.address,broadcast:local.address,netmask:local.netmask,mac:local.mac};
 const virtual={...physical,name:'virtual',address:'10.147.17.59',netmask:'255.255.255.0'};
 let selected=null;const c=new LightingController({replyPort:0,commandPort:server.address().port,networkInterfaces:()=>[virtual,physical],onStatus:()=>{},connectors:{start:async(n)=>{selected=n;},stop:async()=>{}}});t.after(()=>c.disable());
 await c.enable();assert.equal(c.getStatus().state,'ready');assert.equal(selected.address,local.address);assert.deepEqual(replies,[local.address]);await c.disable();
});

test('fog checks booth capability before sending, keeps opening track and accepts only an acknowledged burst',async()=>{
 const c=new LightingController({connectors:{start:async()=>{},stop:async()=>{}},onStatus:()=>{}});
 c.current={...c.getStatus(),enabled:true,state:'ready',address:'10.10.1.241'};c.network={address:'10.10.1.71'};c.owned=true;c.openingTrack='one';
 const sent=[];let capability='hello',action='fog_started';
 c.request=async(op,_,__,payload)=>{sent.push([op,payload]);return{result:op==='hello'?capability:action,timer:true,colors:true,opening:true};};
 await assert.rejects(c.control('fog'),/Install the Fog Burst/);assert.deepEqual(sent,[['hello','fog']]);
 capability='fog_ready';await c.control('fog');assert.equal(c.openingTrack,'one');assert.equal(sent.at(-1)[0],'fog');
 action='fog_busy';await assert.rejects(c.control('fog'),/already has a fog burst/);
});

test('Early Clean verifies the booth before sending and clears the opening track only after acknowledgement', async ()=>{
 const c=new LightingController({connectors:{start:async()=>{},stop:async()=>{}},onStatus:()=>{}});
 c.current={...c.getStatus(),enabled:true,state:'ready',address:'10.10.1.241'};c.network={address:'10.10.1.79'};c.owned=true;c.openingTrack='one';
 const sent=[];let capability='hello',result='early_clean_check_failed';
 c.request=async(op,_,__,payload)=>{sent.push([op,payload]);return {result:op==='hello'?capability:result,timer:false,colors:false,opening:false};};
 await assert.rejects(c.startClub('early_clean'),/Install the Early Clean/);assert.deepEqual(sent,[['hello','early_clean']]);
 capability='early_clean_ready';await assert.rejects(c.startClub('early_clean'),/early_clean_check_failed/);assert.equal(c.openingTrack,'one');
 result='early_clean';await c.startClub('early_clean');assert.equal(c.openingTrack,null);assert.equal(sent.at(-1)[0],'early_clean');
});
test('Stop during the Early Clean compatibility check prevents the pending scene from starting',async()=>{
 const c=new LightingController({connectors:{start:async()=>{},stop:async()=>{}},onStatus:()=>{}});
 c.current={...c.getStatus(),enabled:true,state:'ready',address:'10.10.1.241'};c.network={address:'10.10.1.79'};c.owned=true;
 let answer;const sent=[];
 c.request=async(op)=>{sent.push(op);if(op==='hello')return new Promise(r=>{answer=r;});return {result:'stopped',opening:false,timer:false,colors:false};};
 const opening=c.startClub('early_clean');await c.control('stop');answer({result:'early_clean_ready'});await assert.rejects(opening,/superseded/);
 assert.deepEqual(sent,['hello','stop']);
});

test('pairing and guest tempo validation',()=>{
 const id='a'.repeat(32),nonce='b'.repeat(32);
 for(const op of ['invite','join']){
  for(const bad of ['123','123456789','1234567x',"12345678'"])assert.throws(()=>lightingCommand(op,id,nonce,'192.168.2.130','DJ',bad));
  assert.match(lightingCommand(op,id,nonce,'192.168.2.130','DJ','12345678'),/12345678'$/);
 }
 const reply=tempo=>parseLightingReply(Buffer.concat([oscString('/djbridge/status'),oscString(',s'),
  oscString(['djbridge1',nonce,'shared','gaslight-club-v1','Gaslight_Club_Live','CWXT-E9A9VF8LTU',id,'DJ',11,1,1,1,0,tempo].join('|'))]));
 assert.equal(reply('121.500').sharedBpm,121.5);
 assert.equal(reply('0.000').sharedBpm,0);
 for(const t of ['225.001','10.000','1e2','120.0|5'])assert.equal(reply(t),null);
});
test('Wi-Fi operator controls lighting without starting music, visuals or fog',async t=>{
 const network={name:'wifi',address:'192.168.2.130',broadcast:'192.168.2.255',netmask:'255.255.255.0',mac:'01:02:03:04:05:06'};
 const c=new LightingController({networkInterfaces:()=>[],guestInterfaces:()=>[network],onStatus:()=>{},
  connectors:{start:async()=>assert.fail('duplicate receiver'),stop:async()=>assert.fail('no receiver to close')}});
 c.open=async()=>{};
 const sent=[];
 const results={join:'shared',guest:'shared',leave:'left',resume:'resumed',buildup:'build_mirror',stop:'stopped',white:'white',disco:'disco_active',start:'started',early_clean:'early_clean'};
 c.request=async(op,address,adapter,payload)=>{
  assert.equal(address,'10.10.1.241');assert.equal(adapter,network);sent.push(op);
  return {result:op==='hello'?({buildup:'build_ready',early_clean:'early_clean_ready',disco:'disco_ready'})[payload]:results[op],
   owner:c.ownerId,sharedBpm:127,ownerLabel:'Booth',opening:false,colors:true,timer:true,leaseSeconds:10};
 };
 t.after(()=>c.disable());
 await c.joinLights('84321567');await new Promise(setImmediate);
 assert.equal(c.getStatus().guest,true);assert.equal(c.getStatus().bpm,127);assert.equal(c.getStatus().buildup,'ready');
 assert.equal(c.getVisualLease(),null);c.track('cdj','never');c.tempo(98);
 await assert.rejects(c.control('fog'),/music DJ/);
 await assert.rejects(c.shareLights(true),/music DJ/);
 await c.startClub('buildup');assert.equal(c.getStatus().buildup,'mirror');
 await c.startClub('resume');await c.startClub('disco');await c.startClub();assert.equal(sent.at(-1),'resume');
 await c.control('white');await c.startClub('early_clean');await c.control('stop');await c.startClub();
 results.guest='no_share';await c.tick();
 assert.equal(c.getStatus().state,'off');assert.equal(c.interval,null);
 assert.equal(sent.some(op=>['track','tempo','claim','fog','release'].includes(op)),false);
});
test('music DJ creates and cancels an invitation and the code disappears after joining',async()=>{
 const {c,results,sent}=discoBooth();
 results.invite='invited';results.unshare='unshared';
 const pending=await c.shareLights(true);
 assert.match(pending.inviteCode,/^\d{8}$/);
 assert.deepEqual(sent.at(-1),['invite',pending.inviteCode]);
 results.hello='sharing_active';await c.tick();await new Promise(setImmediate);
 assert.equal(c.getStatus().sharing,'active');assert.equal(c.getStatus().inviteCode,undefined);
 assert.equal((await c.shareLights(false)).sharing,'ready');
});
function discoBooth() {
 const c = new LightingController({connectors:{start:async()=>{},stop:async()=>{},currentTrackKey:()=> 'track-1'},onStatus:()=>{}});
 c.current = {...c.getStatus(),enabled:true,state:'ready',address:'10.10.1.241',disco:'ready'};
 c.network = {address:'10.10.1.79'}; c.owned = true;
 const sent = [];
 const results = {hello:'disco_ready',disco:'disco_active',start:'resumed',stop:'stopped',white:'white',early_clean:'early_clean',heartbeat:'heartbeat'};
 c.request = async (op,_,__,payload) => {
   sent.push([op,payload]);
   return {result:payload==='early_clean'?'early_clean_ready':results[op],owner:c.ownerId,opening:results[op]==='started',timer:true,colors:true,leaseSeconds:12};
 };
 return {c,sent,results};
}
test('Disco Ball requires control, probes capability and never wakes idle or incompatible booths', async ()=>{
 const {c,sent,results}=discoBooth();
 c.current.enabled=false; await assert.rejects(c.startClub('disco'), /Connect lighting/);
 c.current.enabled=true; c.owned=false; await assert.rejects(c.startClub('disco'), /acquire control/);
 assert.deepEqual(sent,[]);
 c.owned=true; results.hello='hello'; await assert.rejects(c.startClub('disco'), /Install the Disco Ball/);
 assert.deepEqual(sent,[['hello','disco']]);
 results.hello='disco_ready';
 for (const [result,pattern] of [['disco_idle', /Start Club Night/],['busy_start', /opening/],['control_error', /could not confirm/]]) {
   results.disco=result; await assert.rejects(c.startClub('disco'),pattern); assert.notEqual(c.getStatus().disco,'active');
 }
 assert.ok(sent.every(([op])=>op==='hello'||op==='disco'));
});
test('Disco Ball is idempotent and Start defers to the console about resuming or opening',async()=>{
 const {c,sent,results}=discoBooth();
 assert.equal((await c.startClub('disco')).disco,'active');
 results.hello='disco_active'; await c.startClub('disco');
 assert.deepEqual(sent.map(([op])=>op),['hello','disco','hello']);
 c.current.disco=null; // A reconnect can hide the active hold until the next probe.
 const resumed=await c.startClub();
 assert.equal(resumed.opening,false);assert.equal(resumed.disco,'ready');assert.equal(c.openingTrack,null);
 results.start='started';const started=await c.startClub();
 assert.equal(started.opening,true);assert.equal(c.openingTrack,'track-1');
 assert.deepEqual(sent.slice(-2).map(([op])=>op),['start','start']);
});
test('Stop interrupts the Disco Ball probe, and scene changes clear the hold',async()=>{
 const {c,sent}=discoBooth();
 for(const action of ['white','early_clean','stop']) {
   await c.startClub('disco');
   const state = action==='early_clean'?await c.startClub(action):await c.control(action);
   assert.equal(state.disco,'ready');
 }
 const send=c.request; let resolve;
 c.request=(op,...args)=>op==='hello'?new Promise(r=>{resolve=r;}):send(op,...args);
 sent.length=0;
 const hold=c.startClub('disco');
 await assert.rejects(c.startClub('disco'),/still finishing/);
 await c.control('stop');resolve({result:'disco_ready',owner:c.ownerId});
 await assert.rejects(hold,/superseded/);
 assert.deepEqual(sent.map(([op])=>op),['stop']);
});
test('An owned heartbeat recovers Disco Ball status and late reports never override Stop',async()=>{
 const {c,sent,results}=discoBooth();
 c.current.disco=null; results.hello='disco_active'; await c.tick(); await Promise.resolve();
 assert.equal(c.getStatus().disco,'active');
 assert.deepEqual(sent,[['heartbeat',undefined],['hello','disco'],['hello','buildup'],['hello','sharing']]);
 const send=c.request; let resolve;
 c.request=(op,...args)=>op==='hello'?new Promise(r=>{resolve=r;}):send(op,...args);
 await c.tick(); await c.control('stop');
 resolve({result:'disco_active',owner:c.ownerId}); await Promise.resolve();
 assert.equal(c.getStatus().disco,'ready');
 c.request=send;results.hello='hello';await c.tick();await Promise.resolve();
 assert.equal(c.getStatus().state,'ready');assert.equal(c.getStatus().disco,'unavailable');
});
test('Early Clean enables tempo input from Off and returns it to Off if the booth lacks the scene', async ()=>{
 for (const supported of [true,false]) {
  const c=new LightingController({connectors:{start:async()=>{},stop:async()=>{}},onStatus:()=>{}});
  let enables=0,disables=0;
  c.enable=async()=>{enables++;c.current={...c.current,enabled:true,state:'ready',address:'10.10.1.241'};c.network={address:'10.10.1.79'};c.owned=true;return c.getStatus();};
  c.disable=async()=>{disables++;c.current.enabled=false;return c.getStatus();};
  c.request=async(op)=>({result:op==='hello'?(supported?'early_clean_ready':'hello'):'early_clean',timer:false,colors:false,opening:false});
  if(supported) await c.startClub('early_clean'); else await assert.rejects(c.startClub('early_clean'),/Install the Early Clean/);
  assert.equal(enables,1);assert.equal(disables,supported?0:1);assert.equal(c.getStatus().enabled,supported);
 }
});

test('Build Up requires an acknowledged booth, live tempo and ownership. Resume is a separate verb',async()=>{
 const {c,sent,results}=discoBooth();
 c.current.buildup='ready';
 await assert.rejects(c.startClub('buildup'), /tempo/);
 c.current.bpm=124;c.current.buildup='unavailable';
 await assert.rejects(c.startClub('buildup'),/update/);
 assert.equal(sent.length,0);
 c.current.buildup='ready';results.buildup='build_no_tempo';
 await assert.rejects(c.startClub('buildup'),/tempo/);
 results.buildup='build_runway';
 assert.equal((await c.startClub('buildup')).buildup,'runway');
 results.resume='resumed';
 assert.equal((await c.startClub('resume')).buildup,'ready');
 assert.deepEqual(sent.map(([op])=>op),['buildup','buildup','resume']);
 c.request=async()=>({result:'build_runway',owner:'another'});
 await assert.rejects(c.startClub('buildup'),/control changed/);
 assert.equal(c.getStatus().buildup,'ready');
});
test('heartbeat recovers a live build and Stop supersedes its pending acknowledgment',async()=>{
 const {c}=discoBooth();
 c.current.bpm=128;
 const send=c.request;
 c.request=(op,a,n,p)=>p==='buildup'?Promise.resolve({owner:c.ownerId,result:'build_mirror'}):send(op,a,n,p);
 await c.tick();await Promise.resolve();
 assert.equal(c.getStatus().buildup,'mirror');
 c.current.buildup='ready';
 let finish;
 c.request=(op,...args)=>op==='buildup'?new Promise(r=>{finish=r;}):send(op,...args);
 const pending=c.startClub('buildup');
 await c.control('stop');
 finish({owner:c.ownerId,result:'build_mirror'});
 await assert.rejects(pending,/superseded/);
 assert.equal(c.getStatus().buildup,'idle');
});
test('buildup and resume accept only the exact lighting verbs',()=>{
 const id='a'.repeat(32),nonce='b'.repeat(32);
 for(const op of ['buildup','resume']){
  assert.ok(lightingCommand(op,id,nonce,'10.10.1.79','DJ').includes(op+'|'));
  assert.throws(()=>lightingCommand(op,id,nonce,'10.10.1.79','DJ','go'));
 }
 assert.match(lightingCommand('hello',id,nonce,'10.10.1.79','DJ','buildup'),/buildup'$/);
});
test('Main panel banks require an active compatible booth and positive reply, including a guest',async()=>{
 for(const guest of [true,false]){
  const c=new LightingController({connectors:{start:async()=>{},stop:async()=>{}},onStatus:()=>{}});
  c.current={...c.getStatus(),guest,enabled:true,state:'ready',address:'10.10.1.241'}; c.network={address:'10.10.1.79'};c.owned=!guest;
  const calls=[];let capability='hello',result='bank_idle';
  c.request=async(op,_,__,payload)=>{calls.push([op,payload]);return {result:op==='hello'?capability:result,owner:c.ownerId,timer:true,colors:true,opening:false};};
  await assert.rejects(c.startClub('peak'),/active Club Night/);assert.equal(calls.length,0);
  c.current.clubBank='first';await assert.rejects(c.startClub('peak'),/active Club Night/);assert.deepEqual(calls,[['hello','banks']]);
  capability='bank_first';await assert.rejects(c.startClub('peak'),/did not confirm/);
  result='bank_peak';assert.equal((await c.startClub('peak')).clubBank,'peak');
  capability='bank_peak';result='bank_first';assert.equal((await c.startClub('downshift')).clubBank,'first');
  assert.deepEqual(calls.slice(-4).map(([op])=>op),['hello','peak','hello','downshift']);
 }
});
test('Stopping cancels any in-flight energy bank check', async()=>{
 const c=new LightingController({connectors:{start:async()=>{},stop:async()=>{}},onStatus:()=>{}});
 c.current={...c.getStatus(),enabled:true,state:'ready',address:'10.10.1.241',clubBank:'peak'};c.network={address:'10.10.1.79'};c.owned=true;
 const calls=[];let complete;
 c.request=async(op)=>{calls.push(op);return op==='hello'?new Promise(r=>{complete=r}):{result:'stopped',owner:c.ownerId};};
 const pending=c.startClub('downshift');await c.control('stop');complete({result:'bank_peak',owner:c.ownerId});
 await assert.rejects(pending,/superseded/);assert.deepEqual(calls,['hello','stop']);assert.equal(c.getStatus().clubBank,undefined);
});
