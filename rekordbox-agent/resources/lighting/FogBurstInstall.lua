-- Wrapped as a self-contained importable MA plugin by build-lighting-installers.js.
return function(source, expectedBlocks)
 local function o(s)return ObjectList(s)[1]end
 local function c(s)local r=Cmd(s);assert(r=='OK',s..' returned '..tostring(r))end
 local function show()return tostring(Root().ManetSocket.Showfile):gsub('%.show$','')end
 local dest=show()
 local function report(s)
  local f=assert(io.open(GetPath('plugins')..'/Gaslight-Fog-Install.txt','w'));f:write(s);f:close();Printf('%s',s)
 end
 local function blocks()
  c('Export Plugin 930 "Gaslight-Fog-Readback.xml" /Overwrite /NC')
  local f=assert(io.open(GetPath('plugins')..'/Gaslight-Fog-Readback.xml','rb'));local body=f:read('*a');f:close()
  local t={};for b in body:gmatch('<Block%s+Base64="([^"]+)"')do t[#t+1]=b end
  return table.concat(t,':')
 end
 local function data(s)return assert(GetPresetData(assert(o(s),s),false,true).by_fixtures)end
 local function onlyHaze(s,amount)
  local t=data(s);local row=assert(t['501']);local dim=assert(row.Dimmer)
  for id in pairs(t)do assert(id=='501','Extra fixture in '..s)end
  for a in pairs(row)do assert(a=='Dimmer','Extra attribute in '..s)end
  assert(#dim==1 and math.abs(dim[1].absolute-amount)<.01 and dim[1].relative==nil,'Wrong level in '..s)
 end
 local title='TITAN H4 - 30 SECOND BURST'
 local function verify()
  local s=assert(o('Sequence 699'));assert(s.Name==title and not s.AutoStart and not s.WrapAround)
  onlyHaze('Sequence 699 Cue 1 Part 0',100);onlyHaze('Sequence 699 Cue 2 Part 0',0)
  local q=o('Sequence 699 Cue 2');local part=o('Sequence 699 Cue 2 Part 0')
  assert(q.TrigType=='Time' and math.abs(tonumber(q.TrigTime)-30)<.001 and part.Command=='Off Sequence 699' and part.CommandEnabled,'Release cue differs')
  assert(not s:HasActivePlayback(),'Burst playback is active')
 end
 local ok,e=pcall(function()
  local host=tostring((Root().ManetSocket:Get('HOSTNAME')))
  local rehearsal=dest=='Gaslight_Club_Fog_Nov27' and host~='CWXT-E9A9VF8LTU' and not Root().ManetSocket.EnableNetwork
  assert(rehearsal or (dest=='Gaslight_Club_Live' and host=='CWXT-E9A9VF8LTU'),'Wrong show or station')
  assert(o('Sequence 698') and o('Sequence 698').Name=='HAZE - TITAN H4','Titan H4 base missing')
  onlyHaze('Sequence 698 Cue 1 Part 0',30)
  assert(o('Plugin 930') and o('Plugin 930').Name=='DJ BRIDGE CLUB','Wrong controller')
  assert(load(source),'New controller does not compile')
 end)
 if not ok then report('PREFLIGHT '..tostring(e));return end
 local old=blocks()
 if old==expectedBlocks and o('Sequence 699') then
  local ok,e=pcall(verify);report(ok and 'PASS - Fog Burst already installed and verified' or 'FAILED '..tostring(e));return
 end
 local hash=2166136261;for i=1,#old do hash=((hash ~ old:byte(i))*16777619)&0xffffffff end
 local verifiedBase=#old==17865 and hash==0xab2bcf4f
 if (old~=expectedBlocks and not verifiedBase) or o('Sequence 699')then report('PREFLIGHT - Expected the verified 7% club controller and empty Sequence 699. Inspect changes before installation.');return end
 local function releaseProgrammer()Cmd('ClearAll');Cmd('Blind Off')end
 local ok,e=pcall(function()
  c('Blind On');c('ClearAll');c('Fixture 501');c('Attribute Dimmer At Absolute Percent 100')
  c('Store Sequence 699 Cue 1 /NC');c('Label Sequence 699 "'..title..'"')
  c('ClearAll');c('Fixture 501');c('Attribute Dimmer At Absolute Percent 0')
  c('Store Sequence 699 Cue 2 /NC');c('ClearAll')
  local s=o('Sequence 699');s.AutoStart=false;s.AutoStop=false;s.WrapAround=false;s.UseExecutorTime=false;s.OffWhenOverridden=false
  s.OffTime=0
  for i=1,2 do local p=o('Sequence 699 Cue '..i..' Part 0');p.CueInFade=0;p.CueOutFade=0 end
  local q=o('Sequence 699 Cue 2');q.TrigType='Time';q.TrigTime=30
  local p=o('Sequence 699 Cue 2 Part 0');p.Command='Off Sequence 699';p.CommandEnabled=true;p.CommandDelay=0
 end)
 releaseProgrammer()
 if not ok then report('FAILED '..tostring(e)..'. Reload the backup before retrying.');return end
 Timer(function()
  local ok,e=pcall(function()
   assert(show()==dest,'Show changed');verify();o('Plugin 930'):Ptr(1).FileContent=source
   assert(blocks()==expectedBlocks,'Native controller source differs')
   onlyHaze('Sequence 698 Cue 1 Part 0',30)
  end)
  report(ok and 'PASS - Full burst, automatic 30s release, normal haze and Bridge controller verified.' or 'FAILED '..tostring(e)..'. Reload the backup before retrying.')
 end,.5,1)
end
