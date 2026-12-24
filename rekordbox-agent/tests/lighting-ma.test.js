const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require('fengari');
const plugin = fs.readFileSync('resources/lighting/GaslightBridge.lua','utf8');
const installer = fs.readFileSync('resources/lighting/Install Gaslight Bridge.lua','utf8');
const fixtures = `
now=0; jobs={}; commands={}; objects={}; lastReply=''
function Time()return now end
function Printf(...)end
function Timer(f,delay,count)table.insert(jobs,{f=f,at=now+delay})end
function advance(t)
 while true do local index=nil;local at=t+1;for i,x in ipairs(jobs)do if x.at<=t and x.at<at then at=x.at;index=i end end;if not index then break end;local job=table.remove(jobs,index);now=job.at;job.f()end;now=t
end
function object(s)
 if not objects[s]then objects[s]={master=100,temp=0,active=false,Note='on|auto',GetFader=function(self,opt)return opt.token=='FaderTemp'and self.temp or self.master,{}end,HasActivePlayback=function(self)return self.active end}end
 return objects[s]
end
function ObjectList(s)return{object(s)}end
object('Sequence 121').Get=function(self,key)
 assert(key=='CurrentCue')
 return self.cue and 'Sequence 121.'..self.cue
end
hostname='CWXT-E9A9VF8LTU'
root={ManetSocket={Showfile='Gaslight_Club_Live',Get=function(_,k)return hostname end}}
function Root()return root end
function Cmd(s)
 if s:find(';',1,true)then
  for piece in s:gmatch('[^;]+')do Cmd(piece:match('^%s*(.-)%s*$'))end
  return 'OK'
 end
 commands[#commands+1]=s
 local g,level=s:match('^FaderMaster Group (%d+) At ([%d.]+)$');if g then object('Group '..g).master=tonumber(level)end
 local id,v=s:match('^FaderMaster Sequence (%d+) At ([%d.]+)$');if id then object('Sequence '..id).master=tonumber(v)end
 v=s:match('^FaderMaster Master 2.1 At ([%d.]+)$');if v then object('Master 2.1').master=tonumber(v)end
 id,v=s:match('^FaderTemp Sequence (%d+) At ([%d.]+)$');if id then object('Sequence '..id).temp=tonumber(v)end
 local target,sequence=s:match('^Goto Cue (%d+) Sequence (%d+)$')
 if sequence then local q=object('Sequence '..sequence);q.active=true;q.cue=tonumber(target)end
 id=s:match('^Off Sequence (%d+)$');if id then object('Sequence '..id).active=false end
 local first,last=s:match('^Off Sequence (%d+) Thru (%d+)$');if first then for n=tonumber(first),tonumber(last)do object('Sequence '..n).active=false end end
 first,last,v=s:match('^FaderTemp Sequence (%d+) Thru (%d+) At ([%d.]+)$');if first then for n=tonumber(first),tonumber(last)do object('Sequence '..n).temp=tonumber(v)end end
 local seq,cue=s:match("^Plugin 901 '(%d+):(%d+)'$");if seq then object('Sequence '..seq).active=true;object('Sequence '..seq).cue=tonumber(cue)end
 if s=='Go+ Macro 3701'then object('Sequence 160').active=true end
 if s=="Plugin 920 'auto_on'"then object('Sequence 117').active=true;object('Sequence 18').master=100 end
 if s=="Plugin 920 'off'"then Timer(function()object('Sequence 117').active=false;object('Sequence 18').active=false;object('Sequence 18').master=0 end,.05,1)end
 if s:match('^SendOSC')then lastReply=s end
 return 'OK'
end
function request(op,owner,nonce,payload)bridge(nil,op..'|'..owner..'|'..nonce..'|10.10.1.72|Test DJ|'..(payload or'-'))end
owner=string.rep('a',32);other=string.rep('b',32)
`;
function run(body) {
 const L=lauxlib.luaL_newstate();lualib.luaL_openlibs(L);
 const source=fixtures+'\nbridge=(function()\n'+plugin+'\nend)()\n'+body;
 const status=lauxlib.luaL_dostring(L,to_luastring(source));
 if(status!==lua.LUA_OK) assert.fail(to_jsstring(lua.lua_tostring(L,-1)));
 lua.lua_close(L);
}
test('actual MA Lua enforces leases, rejects wrong owner, and expires without a background loop',()=>run(`
 request('claim',owner,string.rep('1',32));assert(lastReply:find('|claimed|',1,true))
 request('claim',other,string.rep('2',32));assert(lastReply:find('|busy|',1,true))
 local n=#commands;request('start',other,string.rep('3',32));assert(lastReply:find('|not_owner|',1,true));assert(#commands==n+1)
 now=13;request('claim',other,string.rep('4',32));assert(lastReply:find('|claimed|',1,true))
 request('release',other,string.rep('5',32));assert(lastReply:find('|released|',1,true));assert(#jobs==0)
`));
test('MA Lua runs a 30-second movers-only white opening, ignores song changes during it, then rotates once',()=>run(`
 object('Sequence 140').active=true;object('Sequence 151').active=true
 request('claim',owner,string.rep('1',32));request('start',owner,string.rep('2',32));advance(1.5)
 assert(lastReply:find('|started|',1,true));assert(object('Sequence 121').cue==12)
 assert(not object('Sequence 160').active)
 for id,w in pairs({[11]=70,[12]=80,[13]=65,[14]=0,[15]=0,[16]=0,[17]=0,[18]=0})do assert(object('Sequence '..id).master==w)end
 for id=11,13 do assert(object('Sequence '..id).active)end
 for id=14,18 do assert(not object('Sequence '..id).active)end
 assert(not object('Sequence 114').active and not object('Sequence 117').active)
 for id=101,103 do assert(object('Sequence '..id).temp==100)end
 assert(not object('Sequence 140').active and object('Sequence 140').temp==0)
 assert(not object('Sequence 151').active and object('Sequence 151').temp==0)
 local all=table.concat(commands,';');assert(all:find('Set Sequence 101 Thru 103 Property SpeedScale Div16',1,true));assert(all:find('Set Sequence 111 Thru 114 Property SpeedScale Div4',1,true))
 request('track',owner,string.rep('3',32),'cdj');assert(lastReply:find('|track|',1,true));assert(not object('Sequence 160').active)
 advance(31);assert(not object('Sequence 160').active)
 advance(32);assert(object('Sequence 160').active)
 for id=14,18 do assert(object('Sequence '..id).active)end
 assert(object('Sequence 117').active and object('Sequence 117').temp==100)
 assert(object('Sequence 18').master==50)
 local starts=0;local whites=0;for _,c in ipairs(commands)do if c=='Go+ Macro 3701'then starts=starts+1 end;if c=="Plugin 901 '121:12'"then whites=whites+1 end end
 assert(starts==1 and whites==1)
 advance(400);local starts2=0;for _,c in ipairs(commands)do if c=='Go+ Macro 3701'then starts2=starts2+1 end end;assert(starts2==1)
`));
test('the deferred fader pass cannot advance Clean White to the next color',()=>run(`
 local palette=object('Sequence 121')
 local original=Cmd
 function Cmd(s)
  local result=original(s)
  -- On the XT, a second Temp activation advanced the already playing color cue.
  if s=='FaderTemp Sequence 121 At 100' and palette.active then
   Timer(function()palette.cue=palette.cue+1 end,.1,1)
  end
  return result
 end
 request('claim',owner,string.rep('1',32));request('start',owner,string.rep('2',32))
 advance(.5);assert(palette.active and palette.cue==12)
 advance(1.2);assert(lastReply:find('|started|',1,true) and palette.cue==12)
 advance(31);assert(palette.cue==12 and not object('Sequence 160').active)
 advance(32);assert(object('Sequence 160').active)
`));
for (const [fault, change] of [
 ['wrong palette', "object('Sequence 121').cue=13"],
 ['inactive white palette', "object('Sequence 121').active=false"],
 ['active color flow', "object('Sequence 122').active=true"]
]) test('opening rejects '+fault+' and leaves the rotation off',()=>run(`
 request('claim',owner,string.rep('1',32));request('start',owner,string.rep('2',32))
 advance(1); ${change}
 advance(1.2);assert(lastReply:find('|start_check_failed|',1,true))
 advance(32);assert(not object('Sequence 160').active)
`));
test('MA Lua ignores foreign show/station and malformed commands without output',()=>run(`
 root.ManetSocket.Showfile='Band Show';request('claim',owner,string.rep('1',32));assert(#commands==0)
 root.ManetSocket.Showfile='Gaslight_Club_Live';hostname='Other';request('claim',owner,string.rep('1',32));assert(#commands==0);hostname='CWXT-E9A9VF8LTU'
 root.ManetSocket.Showfile='Gaslight_Club_Live';bridge(nil,"claim|bad|bad|8.8.8.8|bad|-");assert(#commands==0)
 request('claim',owner,string.rep('2',32));local n=#commands;request('tempo',owner,string.rep('3',32),'226');assert(#commands==n+1 and lastReply:find('|bad_tempo|',1,true))
`));
test('manual End Opening leaves the intro once and keeps manual movement-size overrides',()=>run(`
 request('claim',owner,string.rep('1',32));request('start',owner,string.rep('2',32));advance(1.5)
 object('Sequence 101').temp=42
 request('normal',owner,string.rep('3',32));assert(lastReply:find('|normal|',1,true));assert(object('Sequence 101').temp==42)
 request('normal',owner,string.rep('4',32))
 local starts=0;local nexts=0;for _,c in ipairs(commands)do if c=='Go+ Macro 3701'then starts=starts+1 end;if c=="Plugin 902 'next'"then nexts=nexts+1 end end
 assert(starts==1 and nexts==1)
`));
test('MA installer refuses occupied slots and creates feedback only without starting lights',()=>run(`
 local exists={};local previous=ObjectList
 function ObjectList(s)if s=='Plugin 930'or s=='OSC 2'then return exists[s]and{object(s)}or{}end;return previous(s)end
 local oldcmd=Cmd
 function Cmd(s)
  if s=='Store Plugin 930 /NC'then exists['Plugin 930']=true;object('Plugin 930').Append=function(self)local part={};self[1]=part;return part end end
  if s=='Store OSC 2 /NC'then exists['OSC 2']=true end
  return oldcmd(s)
 end
 local expected=[====[${plugin}]====]
 Enums={PathType={ImportExport=1}}
 function GetPath(kind)assert(kind=='plugins');return'/mock'end
 io.open=function(name,mode)assert(name=='/mock/GaslightBridge.lua'and mode=='r');return{read=function()return expected end,close=function()end}end
 function MessageBox(_)end
 local install=assert(load([====[${installer}]====]))
 install();assert(object('Plugin 930')[1].FileContent==expected)
 local row=object('OSC 2');assert(row.Port==9150 and row.Send and row.SendCommand and not row.Receive and not row.ReceiveCommand)
 assert(object('OSC').EnableOutput)
 for _,c in ipairs(commands)do assert(not c:match('^Go')and not c:match('^Fader')and not c:match('^Patch'))end
 local n=#commands;assert(not pcall(install));assert(#commands==n)
`));
test('native deferred selector completion cannot undo final opening sizes or strobe brightness',()=>run(`
 local original=Cmd
 function Cmd(s)
  local result=original(s)
  if s=="Plugin 901 '101:13'"then Timer(function()
   object('Sequence 18').master=100
   object('Sequence 101').temp=75;object('Sequence 102').temp=80
  end,.05,1)end
  return result
 end
 request('claim',owner,string.rep('1',32));request('start',owner,string.rep('2',32));advance(1.5)
 assert(lastReply:find('|started|',1,true))
 assert(object('Sequence 18').master==0 and object('Sequence 101').temp==100 and object('Sequence 102').temp==100)
`));
test('Stop Show cancels an opening in progress and delayed selector revival without bringing intensity back',()=>run(`
 request('claim',owner,string.rep('1',32));request('start',owner,string.rep('2',32))
 request('stop',other,string.rep('3',32));assert(lastReply:find('|not_owner|',1,true))
 request('stop',owner,string.rep('4',32));local index=#commands
 Timer(function()object('Sequence 101').active=true end,.1,1)
 advance(40)
 assert(lastReply:find('|stopped|',1,true))
 assert(object('Master 2.1').master==0 and not object('Sequence 101').active)
 for i=index+1,#commands do assert(commands[i]~='FaderMaster Master 2.1 At 100')end
 assert(not object('Sequence 160').active)
`));
test('White Only restores steady white and normal levels with movement and rhythm stopped',()=>run(`
 request('claim',owner,string.rep('1',32))
 for _,id in ipairs({101,102,103,111,112,113,114,117,122,140,160})do object('Sequence '..id).active=true end
 request('white',owner,string.rep('2',32));advance(1.5)
 assert(lastReply:find('|white|',1,true))
 assert(object('Master 2.1').master==100 and object('Sequence 121').cue==12)
 for _,id in ipairs({101,102,103,111,112,113,114,115,116,117,122,140,160})do assert(not object('Sequence '..id).active)end
 assert(object('Sequence 18').active and object('Sequence 18').master==50)
 bridge(nil,'manual_stop');advance(3);assert(object('Master 2.1').master==0)
`));

test('native show-control installer compiles before any mutation',()=>run(`assert(load([====[${fs.readFileSync('resources/lighting/Install Show Controls.lua','utf8')}]====]))`));
test('native venue profile ignores virtual-adapter replies before changing ownership or OSC destination',()=>run(`
 bridge(nil,'claim|'..owner..'|'..string.rep('1',32)..'|10.147.17.59|Virtual|-');assert(#commands==0)
 request('claim',other,string.rep('2',32));assert(lastReply:find('|claimed|',1,true))
`));

test('opening keeps every non-mover master at zero even if MA auto-starts a base playback',()=>run(`
 local original=Cmd
 function Cmd(s)local result=original(s);if s=='Off Sequence 14 Thru 18'then Timer(function()object('Sequence 18').active=true end,.15,1)end;return result end
 request('claim',owner,string.rep('1',32));request('start',owner,string.rep('2',32));advance(2)
 assert(lastReply:find('|started|',1,true));for id=14,18 do assert(object('Sequence '..id).master==0)end
 advance(32);assert(object('Sequence 160').active);assert(object('Sequence 18').master==50)
`));

test('normal handoff settles PAR depth after the timer selector primes a full-depth layer',()=>run(`
 local old=Cmd
 function Cmd(s)local result=old(s);if s=='Go+ Macro 3701'then Timer(function()object('Sequence 114').temp=100 end,1.2,1)end;return result end
 request('claim',owner,string.rep('1',32));request('start',owner,string.rep('2',32));advance(34)
 assert(object('Sequence 114').temp==30 and object('Sequence 18').master==50)
`));

const rig = `
 object('Sequence 698').Name='HAZE - TITAN H4'
 object('Sequence 699').Name='TITAN H4 - 30 SECOND BURST'
 object('Sequence 698').master=50;object('Sequence 698').active=true
 request('claim',owner,string.rep('1',32))
`;
test('full fog uses only the timed overlay, ignores repeat/foreign requests and ends after Bridge disconnects',()=>run(rig+`
 request('hello',owner,string.rep('2',32),'fog');assert(lastReply:find('|fog_ready|',1,true))
 request('fog',other,string.rep('3',32));assert(lastReply:find('|not_owner|',1,true))
 request('fog',owner,string.rep('4',32));assert(lastReply:find('|fog_started|',1,true))
 advance(10);request('fog',owner,string.rep('5',32));assert(lastReply:find('|fog_busy|',1,true))
 request('fog',owner,string.rep('4',32));assert(lastReply:find('|fog_started|',1,true))
 request('release',owner,string.rep('6',32));advance(29.9);assert(object('Sequence 699').active)
 object('Sequence 698').master=33.333;advance(30.01)
 assert(not object('Sequence 699').active and object('Sequence 698').active and object('Sequence 698').master==33.333)
 local calls=0;for _,c in ipairs(commands)do if c=='Goto Cue 1 Sequence 699'then calls=calls+1 end end;assert(calls==1)
`));
test('missing fog setup and reduced grand master fail without raising intensity',()=>run(rig+`
 object('Sequence 699').Name='OTHER'
 request('fog',owner,string.rep('2',32));assert(lastReply:find('|fog_unavailable|',1,true))
 object('Sequence 699').Name='TITAN H4 - 30 SECOND BURST';object('Master 2.1').master=50
 request('fog',owner,string.rep('3',32));assert(lastReply:find('|fog_master_low|',1,true))
 assert(not object('Sequence 699').active and object('Master 2.1').master==50)
`));
for (const action of ['stop','white']) test(action+' cancels fog immediately, with no delayed restoration',()=>run(rig+`
 request('fog',owner,string.rep('2',32));advance(5);bridge(nil,'manual_${action}');assert(not object('Sequence 699').active)
 advance(35);assert(not object('Sequence 699').active and not object('Sequence 698').active)
`));

const earlyScene = `
 object('Sequence 697').Name='EARLY CLEAN - SHEHDS'
 object('Sequence 697').SpeedMaster='A9 Club BPM'
 object('Macro 9563.1').Command="Plugin 930 'manual_early_clean'"
`;
test('Early Clean probes without lighting output and requires the current owner and matching scene',()=>run(rig+earlyScene+`
 local n=#commands;request('hello',other,string.rep('2',32),'early_clean')
 assert(lastReply:find('|early_clean_ready|',1,true) and #commands==n+1)
 request('early_clean',other,string.rep('3',32));assert(lastReply:find('|not_owner|',1,true))
 object('Macro 9563.1').Command='Changed'
 request('hello',owner,string.rep('4',32),'early_clean');assert(lastReply:find('|early_clean_unavailable|',1,true))
 request('early_clean',owner,string.rep('5',32));assert(lastReply:find('|early_clean_unavailable|',1,true))
 assert(not object('Sequence 697').active and #commands==n+4)
`));
test('Early Clean acknowledges actual playback once, cancels the opening, and releases on White, Start or Stop',()=>run(rig+earlyScene+`
 request('start',owner,string.rep('2',32));advance(1.5)
 local nonce=string.rep('3',32)
 request('early_clean',owner,nonce);request('early_clean',owner,nonce)
 advance(3);assert(lastReply:find('|early_clean|',1,true) and object('Sequence 697').active)
 request('early_clean',owner,nonce)
 local count=0;for _,c in ipairs(commands)do if c=='Goto Cue 1 Sequence 697' then count=count+1 end end
 assert(count==1);advance(34);assert(not object('Sequence 160').active and not object('Sequence 698').active)
 bridge(nil,'manual_white');advance(36);assert(not object('Sequence 697').active)
 bridge(nil,'manual_early_clean');advance(38);assert(object('Sequence 697').active)
 bridge(nil,'manual_start');advance(40);assert(not object('Sequence 697').active)
 bridge(nil,'manual_early_clean');advance(42);bridge(nil,'manual_stop');advance(45)
 assert(not object('Sequence 697').active and object('Master 2.1').master==0)
`));
test('Stop supersedes a remote Early Clean during its fade and cancels its pending acknowledgement',()=>run(rig+earlyScene+`
 local n=string.rep('2',32);request('early_clean',owner,n);advance(.6)
 bridge(nil,'manual_stop');assert(lastReply:find('|early_clean_cancelled|',1,true))
 advance(5);assert(not object('Sequence 697').active and object('Master 2.1').master==0)
 request('early_clean',owner,n);assert(lastReply:find('|early_clean_cancelled|',1,true))
`));

// A manually adjusted look, different from rotation cue 7. Replaying that
// look's selectors on return would overwrite the actual movement on stage.
const discoRig = rig+`
 os.time=function()return 60 end
 local aim=object('Sequence 696');aim.Name='DJ DISCO BALL - AIM'
 object('Sequence 696 Cue 1')
 local rotation=object('Sequence 160')
 rotation.active=true;rotation.cue=7;rotation.Note='0|7'
 local movement={[101]={17,42},[102]={14,78},[103]={16,53}}
 local function current(id)
  local s=object('Sequence '..id)
  s.Get=function(self,key)
   assert(key=='CurrentCue')
   return self.cue and 'Sequence '..id..'.'..self.cue
  end
  return s
 end
 current(160)
 for id,settings in pairs(movement)do
  local s=current(id);s.active=true;s.cue=settings[1];s.temp=settings[2]
 end
 local function unchanged()
  for id,settings in pairs(movement)do
   local s=object('Sequence '..id)
   assert(s.active and s.cue==settings[1] and s.temp==settings[2],'Movement changed on '..id)
  end
  for _,command in ipairs(commands)do
   assert(not command:match("^Plugin 901 '10[123]:") and not command:match('^Off Sequence 10[123]'),command)
   assert(command~='Go+ Macro 3701' and command~="Plugin 901 '121:12'",command)
  end
 end
 local function calls(name)
  local count=0;for _,c in ipairs(commands)do if c==name then count=count+1 end end;return count
 end
 local function expect(op,key,result,who,payload)
  lastReply=''
  request(op,who or owner,string.rep(key,32),payload)
  advance(now+.5)
  assert(lastReply:find('|'..result..'|',1,true),op..' expected '..result..', got '..lastReply)
 end
`;
test('Disco Ball holds rotation, keeps the actual movement and resumes once without replaying the opening',()=>run(discoRig+`
 local n=#commands
 expect('hello','2','disco_ready',owner,'disco')
 expect('disco','3','not_owner',other)
 assert(#commands==n+2 and not aim.active and rotation.active)
 expect('disco','4','disco_active')
 expect('disco','4','disco_active')
 expect('disco','a','disco_active')
 expect('hello','5','disco_active',owner,'disco')
 assert(aim.active and not rotation.active);unchanged()
 assert(calls('Off Sequence 160')==1 and calls('Goto Cue 1 Sequence 696')==1)
 expect('start','6','not_owner',other)
 assert(aim.active and not rotation.active)
 -- Check the one-shot guard at dispatch, before the real Plugin 905 would consume it.
 local original=Cmd
 function Cmd(s)
  if s=='Goto Cue 7 Sequence 160'then
   local expiry=object('Plugin 905').Note:match('^retime|7|([%d.]+)$')
   assert(expiry and tonumber(expiry)>=Time(),'Rotation would replace the previous movement')
  end
  return original(s)
 end
 expect('start','7','resumed')
 expect('start','7','resumed')
 expect('hello','8','disco_ready',owner,'disco')
 advance(40)
 assert(not aim.active and rotation.active and rotation.cue==7)
 assert(calls('Off Sequence 696')==1 and calls('Goto Cue 7 Sequence 160')==1)
 unchanged()
`));
test('Manual Start after Disco Ball leaves disabled rotation off',()=>run(discoRig+`
 rotation.active=false
 object('Sequence 101').active=false;object('Sequence 102').temp=0
 expect('disco','2','disco_active');assert(aim.active)
 bridge(nil,'manual_start');advance(2)
 assert(not aim.active and not rotation.active and calls('Goto Cue 7 Sequence 160')==0)
 assert(not object('Sequence 101').active and object('Sequence 102').temp==0)
 assert(object('Sequence 103').cue==16 and object('Sequence 103').temp==53)
 assert(calls('Go+ Macro 3701')==0)
`));
for(const [condition,setup] of [
 ['a quick change in progress', "object('Plugin 908').Note='busy|10'"],
 ['an unsettled rotation', "rotation.Note='59|7'"],
 ['an unknown timer cue', 'rotation.cue=nil'],
 ['an independently running aim', 'aim.active=true']
]) test('Disco Ball leaves the operator in control during '+condition,()=>run(discoRig+`
 ${setup}
 local n=#commands;local wasActive=aim.active
 expect('disco','2','control_error')
 assert(#commands==n+1 and aim.active==wasActive and rotation.active);unchanged()
`));
test('Failed Disco Ball playback restores rotation and clears the pending return',()=>run(discoRig+`
 local original=Cmd
 function Cmd(s)
  if s=='Goto Cue 1 Sequence 696'then return 'Failed' end
  return original(s)
 end
 expect('disco','2','control_error')
 expect('hello','3','disco_ready',owner,'disco')
 assert(not aim.active and rotation.active and rotation.cue==7)
 assert(calls('Goto Cue 7 Sequence 160')==1);unchanged()
`));
// The XT accepts Goto and Off before the next playback frame is visible.
const delayedDisco = discoRig+`
 local original=Cmd
 local nonce=string.rep('2',32)
 local dropAim=false
 lastReply=''
 function Cmd(s)
  local start=s=='Goto Cue 1 Sequence 696'
  if not start and s~='Off Sequence 696'then return original(s) end
  commands[#commands+1]=s
  if not (start and dropAim)then
   Timer(function()aim.active=start;if start then aim.cue=1 end end,.01,1)
  end
  return 'OK'
 end
`;
test('Delayed Disco Ball playback acknowledges the original request at 300 ms and resumes once',()=>run(delayedDisco+`
 request('disco',owner,nonce)
 assert(not aim.active and lastReply=='')
 advance(.01);assert(aim.active and not rotation.active)
 request('disco',owner,nonce)
 advance(.29);assert(lastReply=='' and calls('Goto Cue 1 Sequence 696')==1)
 advance(.3);assert(lastReply:find('|'..nonce..'|disco_active|',1,true),lastReply)
 assert(aim.active and not rotation.active);unchanged()
 expect('start','3','resumed')
 assert(not aim.active and rotation.active and rotation.cue==7)
 assert(calls('Goto Cue 7 Sequence 160')==1);unchanged()
`));
test('Stop supersedes delayed Disco Ball confirmation without reactivating the aim or rotation',()=>run(delayedDisco+`
 request('disco',owner,nonce)
 advance(.02);assert(aim.active and not rotation.active)
 local stop=string.rep('3',32)
 request('stop',owner,stop)
 advance(3);assert(lastReply:find('|'..stop..'|stopped|',1,true),lastReply)
 assert(not aim.active and not rotation.active and object('Master 2.1').master==0)
 assert(calls('Goto Cue 7 Sequence 160')==0 and calls('Goto Cue 1 Sequence 696')==1)
 for _,s in ipairs(commands)do assert(not s:find('|disco_active|',1,true),s)end
 expect('hello','4','disco_ready',owner,'disco')
`));
test('Delayed Disco Ball check restores rotation when the accepted cue never plays and allows a retry',()=>run(delayedDisco+`
 dropAim=true
 request('disco',owner,nonce)
 advance(.29);assert(lastReply=='' and not aim.active and not rotation.active)
 advance(.3);assert(lastReply:find('|'..nonce..'|control_error|',1,true),lastReply)
 expect('hello','3','disco_ready',owner,'disco')
 assert(not aim.active and rotation.active and rotation.cue==7)
 assert(calls('Goto Cue 7 Sequence 160')==1);unchanged()
 dropAim=false
 expect('disco','4','disco_active')
 assert(aim.active and not rotation.active);unchanged()
`));
test('Returning from Disco Ball respects a blackout and keeps rotation off',()=>run(discoRig+`
 expect('disco','2','disco_active')
 object('Master 2.1').master=0
 expect('start','3','resumed')
 assert(not aim.active and not rotation.active and object('Master 2.1').master==0)
 assert(calls('Goto Cue 7 Sequence 160')==0);unchanged()
`));
for(const [condition,setup] of [
 ['unrelated sequence in slot 696', "aim.Name='OTHER'"],
 ['missing sequence', "local old=ObjectList;function ObjectList(s)if s=='Sequence 696'then return{}end;return old(s)end"],
 ['missing focus cue', "local old=ObjectList;function ObjectList(s)if s=='Sequence 696 Cue 1'then return{}end;return old(s)end"]
]) test('Disco Ball refuses '+condition+' without changing the show',()=>run(discoRig+`
 ${setup}
 local n=#commands
 expect('hello','2','disco_unavailable',owner,'disco')
 expect('disco','3','disco_unavailable')
 assert(#commands==n+2 and not aim.active and rotation.active);unchanged()
`));
for(const [condition,setup] of [
 ['blackout', "object('Master 2.1').master=0"],
 ['Early Clean active', "object('Sequence 697').active=true"],
 ['no running movers', "for id=101,103 do object('Sequence '..id).active=false end"],
 ['zero movement depth', "for id=101,103 do object('Sequence '..id).temp=0 end"]
]) test('Disco Ball leaves '+condition+' untouched',()=>run(discoRig+`
 ${setup}
 local n=#commands;local gm=object('Master 2.1').master
 expect('disco','2','disco_idle')
 assert(#commands==n+1 and not aim.active and rotation.active and object('Master 2.1').master==gm)
`));
test('Disco Ball cannot interrupt the opening or its normal handoff',()=>run(discoRig+`
 request('start',owner,string.rep('2',32))
 advance(1.5);assert(lastReply:find('|started|',1,true))
 expect('disco','3','busy_start')
 assert(not aim.active and not rotation.active and object('Sequence 121').cue==12)
 advance(33);assert(rotation.active and calls('Go+ Macro 3701')==1 and not aim.active)
`));
for(const [action,result] of [['stop','stopped'],['white','white'],['early_clean','early_clean']])
 test(action+' clears Disco Ball and discards its pending return',()=>run(discoRig+earlyScene+`
  expect('disco','2','disco_active')
  assert(aim.active and not rotation.active)
  request('${action}',owner,string.rep('3',32));advance(3)
  assert(lastReply:find('|${result}|',1,true) and not aim.active and not rotation.active)
  expect('hello','4','disco_ready',owner,'disco')
  request('start',owner,string.rep('5',32));advance(6)
  assert(lastReply:find('|started|',1,true) and object('Sequence 121').cue==12)
  assert(not aim.active and not rotation.active and calls('Goto Cue 7 Sequence 160')==0)
 `));

const buildRig=discoRig+`
 local zoneNames={'Stage Movers','Dance Movers','Garage Movers','Up Stage PARs','Down Stage PARs','Side PARs','Bar PARs','Dedicated Strobes'}
 local zones={}
 local speed=object('Master 3.4')
 speed.Name='A9 Club BPM'
 speed.bpm=120
 function speed:GetFaderText()return self.bpm..' *B' end
 local base={84,100,75,93,0,45,66,72}
 for id,name in ipairs(zoneNames)do
  local g=object('Group '..id)
  g.Name=name
  g.master=base[id]
  function g:Get(key)assert(key=='MODE');return 'Scaling'end
  function g:SetFader(opt)
   assert(opt.token=='FaderMaster' and opt.value<=base[id]+.001 and opt.value>=0)
   self.master=opt.value
  end
  zones[id]=g
 end
 local function restored()
  for id,g in ipairs(zones)do assert(g.master==base[id],'trim lost '..id)end
  unchanged()
  assert(not aim.active)
 end
 object('Sequence 121').cue=18;object('Sequence 121').active=true
 object('Sequence 114').temp=47;object('Sequence 114').active=true
 local function checkLook()
  assert(object('Sequence 121').cue==18 and object('Sequence 114').temp==47)
  assert(object('Sequence 698').master==50 and object('Sequence 698').active)
  assert(object('Master 2.1').master==100 and object('Plugin 902').Note=='on|auto')
  assert(calls("Plugin 902 'track_serato'")==0 and calls("Plugin 902 'track_cdj'")==0)
  unchanged()
 end
 local function tempo(bpm)
  speed.bpm=bpm
  request('tempo',owner,string.rep('b',32),tostring(bpm))
 end
 tempo(120)
`;
test('all eight groups pulse, including the bar and dedicated sides, without raising a dark group',()=>run(buildRig+`
 for _,name in ipairs({'runway','mirror','cascade'})do
  tempo(120);local key=({runway='2',mirror='4',cascade='6'})[name]
  expect('buildup',key,'build_'..name)
  local seen={}
  for k=1,50 do
   advance(now+.05)
   for i,g in ipairs(zones)do
    if g.master<base[i]-.5 then seen[i]=true end
    assert(g.master<=base[i])
    if i==8 then assert(g.master>=base[i]*.73)end
   end
  end
  for i=1,8 do assert(seen[i] or base[i]==0,name..' missed '..i)end
  expect('resume',tostring(tonumber(key)+1),'resumed');restored();checkLook()
 end
`))
test('Resume repairs a lost write and late Mirror frame without undoing an operator adjustment',()=>run(buildRig+`
 expect('buildup','2','build_runway');expect('resume','3','resumed')
 tempo(120);expect('buildup','4','build_mirror')
 advance(now+.38)
 local old=zones[2].master;assert(old<base[2]-.5)
 zones[4].SetFader=function()end
 request('resume',owner,string.rep('5',32))
 zones[2].master=old
 zones[6].master=20;base[6]=20
 advance(now+.5);restored();checkLook()
`))
const guestRig=buildRig+`
 local address='192.168.2.130'
 local response=''
 local dest=object('OSC 2').DestinationIP
 function require(lib)
  assert(lib=='socket')
  return {udp=function()return {settimeout=function()end,close=function()end,
   sendto=function(_,packet,ip,port)
    assert(port==9150 and ip==address)
    assert(packet:sub(1,16)=='/djbridge/status' and not packet:find(owner,1,true))
    response=packet
   end}end}
 end
 local function peer(op,key,want,payload,id)
  response=''
  bridge(nil,op..'|'..(id or other)..'|'..string.rep(key,32)..'|'..address..'|Second DJ|'..(payload or '-'))
  advance(now+.5)
  assert(response:find('|'..want..'|',1,true),op..' '..response)
  assert(object('OSC 2').DestinationIP==dest)
 end
`;
test('two operators share the same look, one clock, and separate feedback, with no guest fog',()=>run(guestRig+`
 expect('invite','2','invited',owner,'12345678')
 peer('join','3','no_share','99999999')
 peer('join','4','shared','12345678')
 assert(response:find('|120.000',1,true))
 peer('join','5','no_share','12345678',string.rep('f',32))
 peer('tempo','6','not_owner','142')
 peer('track','7','not_owner','cdj')
 peer('fog','8','not_owner')
 expect('hello','9','sharing_active',owner,'sharing')
 tempo(124)
 peer('buildup','0','build_runway')
 expect('resume','b','resumed');restored()
 expect('buildup','c','build_mirror')
 peer('resume','d','resumed');restored()
 peer('leave','e','left')
 expect('heartbeat','f','heartbeat')
 checkLook()
`))
test('guest access ends on revoke, expiry, or primary release and cannot claim music from Wi-Fi',()=>run(guestRig+`
 expect('invite','2','invited',owner,'12345678')
 peer('join','3','shared','12345678')
 expect('unshare','4','unshared')
 peer('guest','5','no_share')
 expect('invite','6','invited',owner,'88887777')
 peer('join','7','shared','88887777')
 advance(now+6);expect('heartbeat','8','heartbeat');advance(now+6)
 peer('guest','9','no_share')
 expect('invite','a','invited',owner,'11223344')
 peer('join','b','shared','11223344')
 expect('release','c','released')
 peer('guest','d','no_share')
 response='';bridge(nil,'claim|'..other..'|'..string.rep('e',32)..'|'..address..'|Guest|-')
 assert(response=='')
`))
test('three build banks follow live tempo, hold at peak and resume the exact look and timer',()=>run(buildRig+`
 expect('hello','2','build_ready',owner,'buildup')
 expect('buildup','3','not_owner',other)
 expect('buildup','4','build_runway')
 expect('buildup','4','build_runway')
 expect('buildup','5','build_runway')
 assert(not rotation.active and calls('Off Sequence 160')==1)
 assert(zones[1].master<base[1] and zones[5].master==0)
 expect('track','6','track',owner,'cdj')
 expect('track','7','track',owner,'serato')
 expect('disco','8','busy_start')
 for i=1,5 do
  advance(now+5);expect('heartbeat','9','heartbeat')
  assert(not rotation.active and zones[2].master<=100)
 end
 expect('hello','a','build_runway',owner,'buildup')
 checkLook()
 expect('resume','c','resumed')
 assert(rotation.active and rotation.cue==7 and calls('Goto Cue 7 Sequence 160')==1)
 expect('resume','d','resumed')
 restored();checkLook()
 tempo(125);expect('buildup','e','build_mirror')
 bridge(nil,'manual_start');advance(now+1);restored()
 tempo(100);expect('buildup','f','build_cascade')
 expect('start','0','resumed');restored();checkLook()
`));
test('immediate return cancels a pending build and a late retry cannot restart it or cancel Disco Ball',()=>run(buildRig+`
 request('buildup',owner,string.rep('2',32))
 advance(.05)
 expect('resume','3','resumed')
 expect('buildup','2','control_error')
 assert(rotation.active);restored()
 expect('disco','4','disco_active')
 expect('resume','5','resumed')
 assert(aim.active)
 expect('start','6','resumed');restored()
 expect('buildup','7','build_runway')
`))
test('a failed group write restores the previous frame and restarts rotation',()=>run(buildRig+`
 expect('buildup','2','build_runway')
 local original=zones[4].SetFader
 function zonesError(g,opt)g.SetFader=original;error('write failed')end
 zones[4].SetFader=zonesError
 advance(now+.15)
 assert(rotation.active);restored()
`))
test('beat integration follows a tempo change inside a running build',()=>run(buildRig+`
 request('buildup',owner,string.rep('2',32))
 advance(1.01)
 local low=zones[1].master
 tempo(60);advance(2.01)
 assert(zones[1].master>low and zones[1].master<base[1]-.5)
 advance(3.01);assert(zones[1].master>base[1]-.2)
 expect('resume','3','resumed');restored()
`));
test('operator trims win, lost leases unwind, and a late resume cannot replay the white opening',()=>run(buildRig+`
 expect('buildup','2','build_runway')
 zones[2].master=25;base[2]=25
 advance(now+.3);restored();assert(rotation.active)
 expect('buildup','3','build_mirror')
 advance(now+13);restored();assert(rotation.active)
 expect('claim','4','claimed')
 expect('resume','5','resumed')
 checkLook()
 rotation.active=false;tempo(90);expect('buildup','6','build_cascade')
 expect('release','7','released');restored();assert(not rotation.active)
`));
test('idle, wrong names, missing clock and an interrupted build never seize levels',()=>run(buildRig+`
 now=5;expect('buildup','2','build_no_tempo')
 tempo(125);object('Master 2.1').master=0
 expect('buildup','3','build_idle')
 object('Master 2.1').master=100;zones[4].Name='wrong'
 expect('buildup','4','control_error');restored();assert(rotation.active)
 zones[4].Name=zoneNames[4]
 expect('buildup','5','build_runway');object('Master 2.1').master=0
 advance(now+1);restored();assert(not rotation.active and object('Master 2.1').master==0)
`));
for(const action of ['stop','white','early_clean']) test(action+' takes priority over Build Up without delayed rotation',()=>run(buildRig+earlyScene+`
 expect('buildup','2','build_runway')
 bridge(nil,'manual_${action}');advance(40)
 assert(not rotation.active and calls('Goto Cue 7 Sequence 160')==0)
 assert(object('Master 2.1').master==${action==='stop'?0:100})
 assert(object('Sequence 697').active==${action==='early_clean'})
`));
