-- DJ Bridge protocol v1. Install only after backing up Gaslight_Club_Live.
-- No fixture patch, cue library, primary executor or APC mapping is changed here.
local PROFILE='gaslight-club-v1'
local SHOW='Gaslight_Club_Live'
local STATION='CWXT-E9A9VF8LTU'
local OSC_ROW=2
local CLUB_HAZE_PERCENT=7
local owner,label,expires='', '-',0
local starting=false
local opening=false
local recent={}
local generation=0
local pendingStart=nil
local normalrotation
local function o(s)return ObjectList(s)[1]end
local function active(id)local s=o('Sequence '..id);return s and s:HasActivePlayback()or false end
local function showname()return tostring(Root().ManetSocket.Showfile):gsub('%.show$','')end
local function station()return tostring((Root().ManetSocket:Get('HOSTNAME')))end
local function validid(s)return #s==32 and not s:find('[^a-f0-9]')end
local function private(s)
 local a,b,c,d=s:match('^(%d+)%.(%d+)%.(%d+)%.(%d+)$');if not a then return false end
 local t={a,b,c,d};for _,v in ipairs(t)do if tonumber(v)>255 or tostring(tonumber(v))~=v then return false end end
 a,b=tonumber(a),tonumber(b);return a==10 or(a==172 and b>=16 and b<=31)or(a==192 and b==168)
end
local ownerIP,guest,invite
local lastTempo,lastBpm=-math.huge,nil
local routes={}
local function clearShare()
 guest,invite=nil,nil
end
local function expire()
 local now=Time()
 if now>=expires then
  owner,label,expires,ownerIP='','-',0,nil
  lastTempo,lastBpm=-math.huge,nil
  clearShare()
 end
 if guest and now>=guest.untilTime then guest=nil end
 if invite and now>=invite.untilTime then invite=nil end
 for key,r in pairs(routes)do if now>=r.untilTime then routes[key]=nil end end
end
-- Guest responses go to a dedicated UDP destination. Never retarget the
-- primary's queued SendOSC row or disclose its controller ID to the guest.
local function direct(ip,value)
 local function osc(s)return s..string.rep(string.char(0),4-#s%4)end
 local socket=require('socket').udp()
 socket:settimeout(0)
 socket:sendto(osc('/djbridge/status')..osc(',s')..osc(value),ip,9150)
 socket:close()
end
local function reply(nonce,result,ip)
 if not nonce then Printf('Club start: %s',result);return end
 expire()
 local seconds=math.max(0,math.min(12,math.ceil(expires-Time())))
 local colors=o('Plugin 902')and tostring(o('Plugin 902').Note):match('^on|')~=nil
 local route=routes[nonce]
 if route and route.ip==ip then
  routes[nonce]=nil
  local current=guest and guest.id==route.who and guest.ip==ip
  local bpm=Time()-lastTempo<=4 and lastBpm or 0
  local value=table.concat({'djbridge1',nonce,result,PROFILE,SHOW,STATION,current and guest.id or '-',label,current and seconds or 0,'1',active(160)and'1'or'0',colors and'1'or'0',opening and'1'or'0',string.format('%.3f',bpm)},'|')
  direct(ip,value)
  return
 end
 local row=o('OSC '..OSC_ROW);if not row then return end
 row.DestinationIP=ip
 local value=table.concat({'djbridge1',nonce,result,PROFILE,SHOW,STATION,owner~=''and owner or'-',label,seconds,'1',active(160)and'1'or'0',colors and'1'or'0',opening and'1'or'0'},'|')
 Cmd('SendOSC '..OSC_ROW..' "/djbridge/status,s,'..value..'"') if result=='heartbeat' or result=='released' then pcall(function() local p=o('Plugin 931') if p and p.Name=='FNM Visuals' then local msg=result=='heartbeat' and 'owner:'..ip or 'unowned' Cmd('Plugin 931 '..string.char(39)..msg..string.char(39)) end end) end
end
local function command(s)local result=Cmd(s);assert(result=='OK',s..': '..tostring(result))end
local BURST='TITAN H4 - 30 SECOND BURST'
local burstGeneration=0
local burstUntil=0
local lastBurstNonce,lastBurstResult
local function burstSequence()
 local s=o('Sequence 699')
 return s and s.Name==BURST and s
end
local function stopBurst()
 burstGeneration=burstGeneration+1
 burstUntil=0
 local s=burstSequence()
 if s then command('Off Sequence 699')end
end
local function fogBurst(nonce)
 if nonce==lastBurstNonce then return lastBurstResult end
 local s=burstSequence()
 if not s then return 'fog_unavailable' end
 if Time()<burstUntil or s:HasActivePlayback() then return 'fog_busy' end
 if o('Master 2.1'):GetFader({token='FaderMaster'})<99.9 then return 'fog_master_low' end
 if starting then return 'busy_start' end
 burstGeneration=burstGeneration+1
 local token=burstGeneration
 burstUntil=Time()+30
 local ok=pcall(function()
  -- The sequence has its own timed zero/release cue. This watchdog also releases
  -- the overlay if an operator has paused sequence playback.
  Timer(function()
   if token==burstGeneration and showname()==SHOW and station()==STATION then stopBurst()end
  end,30,1)
  command('FaderMaster Sequence 699 At 100')
  command('Goto Cue 1 Sequence 699')
 end)
 if not ok then pcall(stopBurst)end
 lastBurstNonce,lastBurstResult=nonce,ok and 'fog_started' or 'control_error'
 return lastBurstResult
end
local function stopHaze()
 stopBurst()
 local s=o('Sequence 698')
 if s and s.Name=='HAZE - TITAN H4'then command('FaderMaster Sequence 698 At 0; Off Sequence 698')end
end
local function startClubHaze()
 local s=o('Sequence 698')
 if s and s.Name=='HAZE - TITAN H4'then
  -- The dedicated haze cue is capped at30%; Club Start has already opened GM.
  command('FaderMaster Sequence 698 At '..string.format('%.6f',CLUB_HAZE_PERCENT*100/30))
  command('Goto Cue 1 Sequence 698')
 end
end
local function level(id,value)local v=o('Sequence '..id):GetFader({token='FaderMaster'});return math.abs(v-value)<.1 end
local function earlyCleanReady()
 local s=o('Sequence 697')
 return s and s.Name=='EARLY CLEAN - SHEHDS' and s.SpeedMaster=='A9 Club BPM' and
  o('Sequence 697 Cue 1') and o('Macro 9563.1') and o('Macro 9563.1').Command=="Plugin 930 'manual_early_clean'"
end
local pendingEarlyClean
local function cancelEarlyCleanRequest()
 if not pendingEarlyClean then return end
 local n=pendingEarlyClean.nonce
 recent[n]='early_clean_cancelled';reply(n,recent[n],pendingEarlyClean.ip)
 pendingEarlyClean=nil
end
local function releaseEarlyClean()
 local h=o('Sequence 697')
 if h and h.Name=='EARLY CLEAN - SHEHDS' and h:HasActivePlayback()then command('Off Sequence 697')end
end
-- The tagged playback contains only selective Pan/Tilt and static relative zero.
-- Keep the phasers beneath it. 905's retime guard suppresses the cue selector on return.
local held
local function discoCue()
 local s=o('Sequence 696')
 return s and s.Name=='DJ DISCO BALL - AIM' and o('Sequence 696 Cue 1') and s
end
local function moving()
 if o('Master 2.1'):GetFader({token='FaderMaster'})<.1 then return false end
 for i=101,103 do
  if active(i) and o('Sequence '..i):GetFader({token='FaderTemp'})>.1 then return true end
 end
 return false
end
-- A build only attenuates the eight lighting zones. The position, rhythm and
-- palette playbacks continue under it. MA's scaling masters keep the DJ's trim.
local build
local nextPattern=1
local patterns={
 {name='runway', offsets={0,.25,.5,0,.25,.75,.875,.125}},
 {name='mirror', offsets={0,.5,0,.5,0,.5,0,.5}},
 {name='cascade', offsets={0,.5,.75,.125,.375,.625,.875,.25}},
}
local zones={'Stage Movers','Dance Movers','Garage Movers','Up Stage PARs','Down Stage PARs','Side PARs','Bar PARs','Dedicated Strobes'}
local restoring
local master={token='FaderMaster'}
local function buildBpm()
 local speed=o('Master 3.4')
 if not speed or speed.Name~='A9 Club BPM' then return end
 local bpm=tonumber((tostring(speed:GetFaderText(master)):match('[%d.]+')))
 if bpm and bpm>=30 and bpm<=225 then
  -- MA can round the display even when Bridge supplied a fractional tempo.
  if lastBpm and math.abs(bpm-lastBpm)<=.5 then return lastBpm end
  return bpm
 end
end
local function readyForBuild()
 return not (held or starting or opening or pendingEarlyClean or active(696) or active(697)) and moving()
end
local function buildStatus()
 if build then return 'build_'..build.pattern.name end
 return readyForBuild() and 'build_ready' or 'build_idle'
end
local function restoreRotation(cue)
 if not cue or not moving() or active(160) then return end
 -- 905 consumes this guard and re-arms its timer without reselecting any cues.
 local p=assert(o('Plugin 905'))
 p.Note='retime|'..cue..'|'..string.format('%.3f',Time()+10)
 command('Goto Cue '..cue..' Sequence 160')
end
-- Depending on the MA frame boundary we can read the preceding write.
local function ours(z,value)
 return math.abs(value-z.last)<.2 or (z.prev and math.abs(value-z.prev)<.2)
end
local function restoreTrims(b,retry)
 if restoring~=b or build or showname()~=SHOW or station()~=STATION then return true end
 local ok=true
 for i,z in ipairs(b.zones)do
  local restored=pcall(function()
   if z.manual then return end
   local g=o('Group '..i)
   assert(g and g.Name==zones[i] and g:Get('MODE')=='Scaling')
   local v=g:GetFader(master)
   if v==z.base or (retry and math.abs(v-z.base)<.01) then return end
   if not ours(z,v) then z.manual=true;return end
   if retry then
    command('FaderMaster Group '..i..' At '..string.format('%.5f',z.base))
   else g:SetFader({token='FaderMaster',value=z.base}) end
  end)
  ok=ok and restored
 end
 return ok
end
local function releaseBuild(resume)
 local b=build
 if not b then return end
 build=nil
 if b.pending then
  -- A stop or resume can beat the first timer callback. A UDP retry of
  -- the original button must never bring this cancelled build back.
  local nonce=b.pending
  b.pending=nil
  recent[nonce]='control_error'
  pcall(reply,nonce,recent[nonce],b.ip)
 end
 restoring=b
 local ok=restoreTrims(b,false)
 Timer(function()restoreTrims(b,true)end,.12,1)
 Timer(function()
  restoreTrims(b,true)
  if restoring==b then restoring=nil end
 end,.4,1)
 if resume then restoreRotation(b.cue) end
 assert(ok,'Check the stage group masters')
end
local function buildTick(b)
 if build~=b then return end
 if showname()~=SHOW or station()~=STATION then build=nil;return end
 local now=Time()
 if not readyForBuild() or active(160) then releaseBuild(false);return end
 if owner~=b.owner or now>=expires or now-b.at>1 or now<b.at then releaseBuild(true);return end
 local bpm=buildBpm()
 if not bpm then releaseBuild(true);return end
 b.beats=b.beats+(now-b.at)*bpm/60
 b.at=now
 -- Let the existing automatic PAR swells release before sampling the faders.
 if #b.zones==0 then
  for i,name in ipairs(zones)do
   local g=o('Group '..i)
   assert(g and g.Name==name and g:Get('MODE')=='Scaling')
   local base=g:GetFader(master)
   b.zones[i]={handle=g,base=base,last=base}
  end
 end
 local beats=b.beats
 local section=math.min(4,math.floor(beats/8)+1)
 local depth=math.min(1,beats/2)*(.18+.0125*math.min(32,beats))
 local cycles={beats/4,beats/2,beats,beats}
 local turn=cycles[section]
 for i,z in ipairs(b.zones)do
  if o('Group '..i)~=z.handle or not ours(z,z.handle:GetFader(master)) then
   z.manual=true
   releaseBuild(true);return
  end
  local offset=b.pattern.offsets[i]
  if b.pattern.name=='mirror' and section%2==0 then offset=offset+.5 end
  if b.pattern.name=='cascade' and section==3 then offset=-offset end
  local dip=.5-.5*math.cos(2*math.pi*(turn-offset))
  if section==4 then
   -- Converge on the downbeat over the last eight beats, then keep rolling.
   local mix=math.min(1,(beats-24)/8)*.8
   local pulse=.5-.5*math.cos(2*math.pi*turn)
   dip=dip*(1-mix)+pulse*mix
  end
  -- The dedicated side fixtures already carry a beat pulse. Only trim
  -- their brightness gently, leaving their shutter and flash rate alone.
  local target=z.base*(1-depth*dip*(i==8 and .45 or 1))
  z.handle:SetFader({token='FaderMaster',value=target})
  z.prev,z.last=z.last,target
 end
 Timer(b.run,.04,1)
end
local function beginBuild(nonce,ip)
 if build then
  if build.pending==nonce then return end
  return build.pending and 'busy_start' or buildStatus()
 end
 if not readyForBuild() then return 'build_idle' end
 if Time()-lastTempo>4 or not buildBpm() then return 'build_no_tempo' end
 local quick=o('Plugin 908')
 local untilTime=quick and tonumber(tostring(quick.Note):match('^busy|([%d.]+)$'))
 if untilTime and Time()<=untilTime then return 'busy_start' end
 local b={owner=owner,at=Time(),beats=0,pattern=patterns[nextPattern],zones={},pending=nonce,ip=ip}
 if active(160) then
  local timer=o('Sequence 160')
  local since=tonumber(tostring(timer.Note):match('^(%d+)|'))
  if since and os.time()-since<3 then return 'busy_start' end
  b.cue=tostring(timer:Get('CurrentCue')):match('^Sequence 160%.(%d+)$')
  if not b.cue or not o('Plugin 905') or not o('Sequence 160 Cue '..b.cue) then return 'control_error' end
 end
 b.run=function()
  if build~=b then return end
  local ok=pcall(buildTick,b)
  if not ok then pcall(releaseBuild,true) end
  if b.pending and showname()==SHOW and station()==STATION then
   b.pending=nil
   if build==b then nextPattern=nextPattern%#patterns+1 end
   recent[nonce]=build==b and buildStatus() or 'control_error'
   reply(nonce,recent[nonce],ip)
  end
 end
 if restoring then restoreTrims(restoring,true);restoring=nil end
 build=b
 local ok=pcall(function()
  if b.cue then command('Off Sequence 160') end
  Timer(b.run,.18,1)
 end)
 if not ok then pcall(releaseBuild,true) end
end
local function releaseAim(resume)
 local h=held
 if not h then return end
 assert(discoCue()==h.seq,'Aim changed')
 command('Off Sequence 696')
 if resume then restoreRotation(h.cue) end
 held=nil
end
local function aim(nonce,ip)
 if build or starting or opening or pendingEarlyClean then return 'busy_start' end
 local s=discoCue()
 if not s then return 'disco_unavailable' end
 if held and held.pending then
  if held.pending==nonce then return end
  return 'busy_start'
 end
 if held then return held.seq==s and active(696) and 'disco_active' or 'control_error' end
 if not moving() or active(697) then return 'disco_idle' end
 if active(696) then return 'control_error' end
 local q=o('Plugin 908')
 local busy=q and tonumber(tostring(q.Note):match('^busy|([%d.]+)$'))
 if busy and Time()<=busy then return 'control_error' end
 local h={seq=s,pending=nonce}
 local mine=generation
 if active(160) then
  local r=o('Sequence 160')
  local since=tonumber(tostring(r.Note):match('^(%d+)|'))
  if since and os.time()-since<2 then return 'control_error' end
  h.cue=tostring(r:Get('CurrentCue')):match('^Sequence 160%.(%d+)$')
  if not h.cue or not o('Plugin 905') or not o('Sequence 160 Cue '..h.cue) then return 'control_error' end
 end
 held=h
 local ok=pcall(function()
  if h.cue then command('Off Sequence 160') end
  command('Goto Cue 1 Sequence 696')
  -- The XT accepts Goto before playback is visible to Lua.
  Timer(function()
   if showname()~=SHOW or station()~=STATION then return end
   local result='control_error'
   if held==h and mine==generation then
    h.pending=nil
    if discoCue()==s and active(696) and moving() then
     result='disco_active'
    else
     pcall(releaseAim,true)
    end
   end
   recent[nonce]=result
   reply(nonce,result,ip)
  end,.3,1)
 end)
 if not ok then pcall(releaseAim,true) return 'control_error' end
end
local function clubstart(nonce,ip,who,resumeOnly)
 if build or held or resumeOnly then
  local ok=pcall((build or resumeOnly) and releaseBuild or releaseAim,true)
  local result=ok and 'resumed' or 'control_error'
  if nonce then recent[nonce]=result end
  reply(nonce,result,ip)
  return
 end
 local function allowed()
  return showname()==SHOW and station()==STATION and(not who or(owner==who and Time()<expires))
 end
 if starting then reply(nonce,'busy_start',ip);return end
 for _,s in ipairs({11,12,13,14,15,16,17,18,101,102,103,111,112,113,114,117,121,160})do if not o('Sequence '..s)then reply(nonce,'missing_show_objects',ip);return end end
 for _,p in ipairs({901,902,903,905,920})do if not o('Plugin '..p)then reply(nonce,'missing_show_objects',ip);return end end
 for _,x in ipairs({{101,13},{102,13},{103,13},{111,8},{112,8},{113,8},{114,8},{121,12}})do if not o('Sequence '..x[1]..' Cue '..x[2])then reply(nonce,'missing_show_objects',ip);return end end
 if not o('Macro 5')or not o('Macro 3701')then reply(nonce,'missing_show_objects',ip);return end
 cancelEarlyCleanRequest()
 starting=true
 opening=true
 generation=generation+1
 local mine=generation
 pendingStart=nonce and{nonce=nonce,ip=ip}or nil
 local ok=pcall(function()
  releaseEarlyClean();stopHaze()
  command('Off Sequence 160');command('Flash Off Sequence 131 Thru 134');command('Off Sequence 131 Thru 134')
  -- The venue audit found the old absolute aim overlay active at partial Temp.
  -- Release it so the calibrated base and forward IMRELAX phasers own position.
  command('FaderTemp Sequence 140 At 0');command('Off Sequence 140')
  command('FaderTemp Sequence 151 At 0');command('Off Sequence 151')
  command('FaderMaster Master 2.1 At 100')
  for group=1,8 do command('FaderMaster Group '..group..' At 100')end
  command('FaderMaster Group 10 At 100')
  local bases={{11,70},{12,80},{13,65},{14,0},{15,0},{16,0},{17,0},{18,0}}
  for _,x in ipairs(bases)do
   command((x[1]<=13 and 'Goto Cue 1 Sequence 'or'Off Sequence ')..x[1]);command('FaderMaster Sequence '..x[1]..' At '..x[2])
  end
  command('FaderTemp Sequence 115 Thru 116 At 0');command('Off Sequence 115 Thru 116')
  command('Off Sequence 122')
  local effects={{101,13,100},{102,13,100},{103,13,100},{111,8,50},{112,8,65},{113,8,35},{121,12,100}}
  for _,x in ipairs(effects)do command('FaderTemp Sequence '..x[1]..' At '..x[3]);command("Plugin 901 '"..x[1]..":"..x[2].."'")end
  command('Go+ Macro 5')
  command('Set Sequence 101 Thru 103 Property SpeedScale Div16');command('Set Sequence 111 Thru 114 Property SpeedScale Div4')
  command("Plugin 902 'disable'");command("Plugin 920 'off'");command('FaderTemp Sequence 114 At 0');command('Off Sequence 114')
 end)
 if not ok then starting=false;opening=false;reply(nonce,'start_error',ip);return end
 Timer(function()
  if generation~=mine then return end
  if not allowed()then starting=false;pendingStart=nil;opening=false;reply(nonce,'not_owner',ip);return end
  local success=pcall(function()
   command('Off Sequence 14 Thru 18');command('Off Sequence 114');command('Off Sequence 117');command('FaderMaster Sequence 18 At 0')
  end)
  Timer(function()
   if generation~=mine then return end
   if not allowed()then starting=false;pendingStart=nil;opening=false;reply(nonce,'not_owner',ip);return end
   -- Native Cmd dispatches selector plugins asynchronously. Reapply final values
   -- after 901/920 and Macro 5 have finished, then read them on a later frame.
   if success then success=pcall(function()
    command('FaderMaster Sequence 18 At 0');command('Set Sequence 117 Property SpeedScale Div4')
    for _,x in ipairs({{101,100},{102,100},{103,100},{111,50},{112,65},{113,35}})do command('FaderTemp Sequence '..x[1]..' At '..x[2])end
   end)end
   Timer(function()
   if generation~=mine then return end
   if not allowed()then starting=false;pendingStart=nil;opening=false;reply(nonce,'not_owner',ip);return end
   starting=false
   local good=success and active(121)and tostring(o('Sequence 121'):Get('CurrentCue'))=='Sequence 121.12'and not active(122)and not active(160)and active(11)and active(101)and active(102)and active(103)and active(111)and active(112)and active(113)and not active(114)and not active(117)
   for id,wanted in pairs({[11]=70,[12]=80,[13]=65,[14]=0,[15]=0,[16]=0,[17]=0,[18]=0})do good=good and level(id,wanted)end
   -- A zero master guarantees blackout even if MA auto-starts a base playback.
   for id=14,18 do good=good and level(id,0)end
   if good then local hazeOK=pcall(startClubHaze);good=good and hazeOK;if not hazeOK then pcall(stopHaze)end end
   if good then Timer(function()
    if generation==mine and opening and showname()==SHOW and station()==STATION then normalrotation();command("Plugin 902 'next'")end
   end,30,1)end
   if not good then opening=false end
   pendingStart=nil;local result=good and'started'or'start_check_failed'
   if nonce then recent[nonce]=result end;reply(nonce,result,ip)
   end,.2,1)
  end,.5,1)
 end,.4,1)
end
local function utility(action,nonce,ip)
 cancelEarlyCleanRequest()
 if action=='early_clean' and nonce then pendingEarlyClean={nonce=nonce,ip=ip} end
 generation=generation+1;local mine=generation
 starting=false;opening=false
 if pendingStart then
  recent[pendingStart.nonce]='start_cancelled';reply(pendingStart.nonce,'start_cancelled',pendingStart.ip);pendingStart=nil
 end
 local function done(result)
  if action=='early_clean' then pendingEarlyClean=nil end
  if nonce then recent[nonce]=result;reply(nonce,result,ip)else Printf('Club control: %s',result)end
 end
 local function clearEffects()
  releaseBuild(false)
  releaseAim(false)
  releaseEarlyClean();stopHaze()
  command('Off Sequence 160');command("Plugin 902 'disable'")
  if o('Plugin 940')then command("Plugin 940 'stop'")end
  command("Plugin 920 'off'")
  command('Flash Off Sequence 131 Thru 134');command('Off Sequence 131 Thru 134')
  for _,range in ipairs({'101 Thru 103','111 Thru 117','122','140','151','501 Thru 505','601 Thru 606','611 Thru 616','621 Thru 626'})do
   if #ObjectList('Sequence '..range)>0 then command('FaderTemp Sequence '..range..' At 0');command('Off Sequence '..range)end
  end
 end
 local ok=pcall(function()
  stopHaze()
  command('FaderMaster Master 2.1 At 0');clearEffects()
  if action=='stop'or action=='early_clean'then command('Off Sequence 11 Thru 18')end
 end)
 if not ok then done('control_error');return end
 -- A selector that was already yielding must not revive a stopped phaser.
 Timer(function()
  if generation~=mine or showname()~=SHOW then return end
  local success=pcall(clearEffects)
  if action=='stop'then
   Timer(function()
    if generation~=mine or showname()~=SHOW then return end
    local master=o('Master 2.1'):GetFader({token='FaderMaster'})
    done(success and master<.1 and'stopped'or'stop_check_failed')
   end,.2,1)
  elseif action=='early_clean' then
   local ok=success and pcall(function()
    local s=assert(o('Sequence 697'));assert(s.Name=='EARLY CLEAN - SHEHDS' and s.SpeedMaster=='A9 Club BPM')
    command('Off Sequence 11 Thru 18');command('Off Sequence 121')
    for _,id in ipairs({1,2})do
     if o('Group '..id)then command('FaderMaster Group '..id..' At 100')end
    end
    command('FaderMaster Sequence 697 At 100');command('Goto Cue 1 Sequence 697')
   end)
   Timer(function()
    if generation~=mine or showname()~=SHOW then return end
    if ok and active(697)and not active(160)and not active(699)then
     command('FaderMaster Master 2.1 At 100')
     Timer(function()
      if generation~=mine or showname()~=SHOW then return end
      done(active(697) and level(697,100) and o('Master 2.1'):GetFader({token='FaderMaster'})>99.9 and 'early_clean' or 'early_clean_check_failed')
     end,.15,1)
    else releaseEarlyClean();done('early_clean_check_failed')end
   end,.3,1)
  else
   if success then success=pcall(function()
    for group=1,8 do command('FaderMaster Group '..group..' At 100')end
    command('FaderMaster Group 10 At 100')
    for _,x in ipairs({{11,70},{12,80},{13,65},{14,55},{15,55},{16,55},{17,60},{18,50}})do
     command('Goto Cue 1 Sequence '..x[1]);command('FaderMaster Sequence '..x[1]..' At '..x[2])
    end
    command('FaderTemp Sequence 121 At 100');command("Plugin 901 '121:12'")
   end)end
   Timer(function()
    if generation~=mine or showname()~=SHOW then return end
    local good=success and active(121)
    for _,id in ipairs({101,102,103,111,112,113,114,115,116,117,122,140,160})do good=good and not active(id)end
    if good then command('Goto Cue 1 Sequence 18');command('FaderMaster Sequence 18 At 50');command('FaderMaster Master 2.1 At 100')end
    Timer(function()
     if generation~=mine or showname()~=SHOW then return end
     local gm=o('Master 2.1'):GetFader({token='FaderMaster'})
     good=good and gm>99.9 and active(18)and level(18,50)
     done(good and'white'or'white_check_failed')
    end,.2,1)
   end,.3,1)
  end
 end,.55,1)
end
normalrotation=function()
 for _,x in ipairs({{14,55},{15,55},{16,55},{17,60},{18,50}})do command('Goto Cue 1 Sequence '..x[1]);command('FaderMaster Sequence '..x[1]..' At '..x[2])end
 command('FaderTemp Sequence 114 At 30');command('FaderTemp Sequence 117 At 100');command("Plugin 901 '114:8'");command("Plugin 920 'auto_on'");command("Plugin 902 'mode_auto'")
 local mine=generation
 Timer(function()if generation==mine and showname()==SHOW and not opening then command('FaderMaster Sequence 18 At 50');command('Set Sequence 117 Property SpeedScale Div4')end end,.6,1)
 Timer(function()
  if generation==mine and showname()==SHOW and not opening then
   local s=o('Sequence 114');if s:HasActivePlayback()and s:GetFader({token='FaderTemp'})>99.9 then command('FaderTemp Sequence 114 At 30')end
  end
 end,1.8,1)
 local levels={{101,75},{102,80},{103,70},{111,50},{112,65},{113,35},{114,30}}
 for _,x in ipairs(levels)do local seq=o('Sequence '..x[1]);local v=seq:GetFader({token='FaderTemp'});if seq:HasActivePlayback()and v>.1 then if x[1]>=111 or math.abs(v-100)<.1 then command('FaderTemp Sequence '..x[1]..' At '..x[2])end end end
 command('Go+ Macro 3701')
 opening=false
end
return function(_,arg)
 if showname()~=SHOW or station()~=STATION then return end
 -- Local console operators can start without acquiring a network lease.
 -- Existing Bridge ownership and music connections are left intact.
 if arg=='manual_early_clean'then if earlyCleanReady() then utility('early_clean')end;return end
 if arg=='manual_start'then clubstart();return end
 if arg=='manual_stop'or arg=='manual_white'then utility(arg=='manual_stop'and'stop'or'white');return end
 local parts={};for s in(tostring(arg)..'|'):gmatch('(.-)|')do parts[#parts+1]=s end
 if #parts~=6 then return end
 local op,who,nonce,ip,name,payload=table.unpack(parts)
 if not validid(who)or not validid(nonce)or not private(ip)or #name<1 or #name>64 or name:find('[^%w ._-]')then return end
 local wired=ip:match('^10%.10%.1%.%d+$')
 if not wired and not ip:match('^192%.168%.2%.%d+$')then return end
 if ip:match('%.0$') or ip:match('%.255$')then return end
 expire()
 local secondary=guest and guest.id==who and guest.ip==ip
 if op=='join' or op=='guest' or op=='leave' or secondary then
  routes[nonce]={ip=ip,who=who,untilTime=Time()+6}
  if op=='join' and not secondary then
   if invite and not guest and owner~='' and who~=owner and ip~=ownerIP then
    invite.tries=invite.tries-1
    if payload==invite.code then
     invite=nil;guest={id=who,ip=ip,untilTime=Time()+12};secondary=true
    elseif invite.tries<=0 then invite=nil end
   end
  end
  if not secondary then reply(nonce,'no_share',ip);return end
  if op=='join' or op=='guest' then
   guest.untilTime=Time()+12;reply(nonce,'shared',ip);return
  end
  if op=='leave' then guest=nil;reply(nonce,'left',ip);return end
  if not ({hello=true,start=true,resume=true,buildup=true,disco=true,early_clean=true,stop=true,white=true,normal=true})[op] then
   reply(nonce,'not_owner',ip);return
  end
 elseif not wired then return
 elseif guest and guest.ip==ip then return end
 if recent[nonce]then reply(nonce,recent[nonce],ip);return end
 if op=='hello'then
  local result='hello'
  if payload=='fog' then result=burstSequence() and 'fog_ready' or 'fog_unavailable'
  elseif payload=='early_clean' then result=earlyCleanReady() and 'early_clean_ready' or 'early_clean_unavailable' end
  if payload=='disco' then
   result=held and not held.pending and held.seq==discoCue() and active(696) and 'disco_active' or discoCue() and 'disco_ready' or 'disco_unavailable'
  end
  if payload=='buildup' then result=buildStatus() end
  if payload=='sharing' and who==owner and ip==ownerIP then result=guest and 'sharing_active' or invite and 'sharing_open' or 'sharing_ready' end
  reply(nonce,result,ip);return
 end
 if op=='claim'then
  if owner~=''and owner~=who then reply(nonce,'busy',ip);return end
  owner,label,expires,ownerIP=who,name,Time()+12,ip;reply(nonce,'claimed',ip);return
 end
 if not secondary and (owner~=who or ownerIP~=ip) then reply(nonce,'not_owner',ip);return end
 if op=='invite' then
  if guest or #payload~=8 or not payload:match('^%d+$') then reply(nonce,'share_busy',ip);return end
  invite={code=payload,untilTime=Time()+90,tries=5}
  reply(nonce,'invited',ip);return
 elseif op=='unshare' then clearShare();reply(nonce,'unshared',ip);return end
 if op=='heartbeat'then expires=Time()+12;reply(nonce,'heartbeat',ip)
 elseif op=='release'then owner,label,expires='','-',0;pcall(releaseBuild,true);reply(nonce,'released',ip)
 elseif op=='start'then clubstart(nonce,ip,owner)
 elseif op=='resume' and payload=='-' then clubstart(nonce,ip,owner,true)
 elseif op=='resume' and payload=='disco' then
  if held then clubstart(nonce,ip,owner) else reply(nonce,'resumed',ip) end
 elseif op=='buildup' and payload=='-' then
  local ok,result=pcall(beginBuild,nonce,ip)
  if ok and not result then return end
  recent[nonce]=ok and result or 'control_error'
  reply(nonce,recent[nonce],ip)
 elseif op=='disco' and payload=='-' then
  local ok,result=pcall(aim,nonce,ip)
  if ok and not result then return end
  recent[nonce]=ok and result or 'control_error'
  reply(nonce,recent[nonce],ip)
 elseif op=='early_clean' and payload=='-' then
  if not earlyCleanReady()then reply(nonce,'early_clean_unavailable',ip);return end
  if pendingEarlyClean and pendingEarlyClean.nonce==nonce then return end
  utility('early_clean',nonce,ip)
 elseif op=='fog' and payload=='-' then
  local result=fogBurst(nonce);recent[nonce]=result;reply(nonce,result,ip)
 elseif op=='stop'or op=='white'then utility(op,nonce,ip)
 elseif op=='normal'then
  if opening then local ok=pcall(normalrotation);if not ok then reply(nonce,'start_error',ip);return end;command("Plugin 902 'next'")end
  reply(nonce,'normal',ip)
 elseif op=='tempo'then
  local n=tonumber(payload);if not n or n<30 or n>225 or not payload:match('^[%d.]+$')then reply(nonce,'bad_tempo',ip);return end
  command('Master 3.4 At BPM '..string.format('%.3f',n));lastTempo,lastBpm=Time(),n;reply(nonce,'tempo',ip)
 elseif op=='track'then
  if payload~='cdj'and payload~='serato'then reply(nonce,'bad_source',ip);return end
  if opening or build then reply(nonce,'track',ip);return end
  command("Plugin 902 'track_"..payload.."'");reply(nonce,'track',ip)
 end
 -- Only the small start-request cache is retained; heartbeats/tempo never modify show data.
 local count=0;for _ in pairs(recent)do count=count+1 end;if count>32 then recent={}end
end
