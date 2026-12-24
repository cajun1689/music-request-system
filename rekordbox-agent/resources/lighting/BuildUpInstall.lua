-- Bundled into Install DJ Bridge Build Up.xml. Run between shows on the XT.
local previous=[====[@previous@]====]
local venue=[====[@venue@]====]
local rotation=[====[@rotation@]====]
local swells=[====[@swells@]====]
local firstBank=[====[@firstBank@]====]
local function o(path)return assert(ObjectList(path)[1],path)end
local function checkBooth()
 local station=Root().ManetSocket
 assert(station:Get('HOSTNAME')=='CWXT-E9A9VF8LTU' and station.Showfile:gsub('%.show$','')=='Gaslight_Club_Live','Select the club show on the XT')
 assert(o('Master 2.1'):GetFader({token='FaderMaster'})==0,'Stop Show before installation')
 for _,id in ipairs({101,102,103,114,160,696,697,698,699})do
  assert(not o('Sequence '..id):HasActivePlayback(),'Playback active '..id)
 end
 assert(o('Plugin 930').Name=='DJ BRIDGE CLUB' and o('Master 3.4').Name=='A9 Club BPM','Check the club controllers')
 local names={'Stage Movers','Dance Movers','Garage Movers','Up Stage PARs','Down Stage PARs','Side PARs','Bar PARs','Dedicated Strobes'}
 local members={'8,13,14,29,42,43,44,45','9,10,11,12,15,16,28,30,31,32,33,34','39,40,41','0,1,2,3,4,5,6,7','21,22,23,24,25,26,35,36','17,18,19,20','46,47,48,49,50,51,52,53,54,55,56','37,38'}
 for i,name in ipairs(names)do
  local g=o('Group '..i)
  assert(g.Name==name and g:Get('MODE')=='Scaling','Check group '..name)
  local ids={}
  for _,v in ipairs(g:Get('SELECTIONDATA'))do ids[#ids+1]=v.sf_index end
  table.sort(ids)
  assert(table.concat(ids,',')==members[i],'Fixture membership changed in '..name)
 end
end
local function backup(slot,tag)
 local dir=GetPath('plugins')
 local file='FNM-BuildUp-'..os.date('!%Y%m%dT%H%M%S')..'-'..tag..'-'..slot..'.xml'
 local p=o('Plugin '..slot)
 assert(p:Count()==1 and p:Export(dir,file),'Could not export '..slot)
 local f=assert(io.open(dir..'/'..file,'rb'))
 local xml=f:read('*a')
 f:close()
 local alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
 local map,bytes={},{}
 for i=1,64 do map[alphabet:sub(i,i)]=i-1 end
 for block in xml:gmatch('<Block%s+Base64="([^"]+)"')do
  local bits,buffer=0,0
  for letter in block:gmatch('[^=]')do
   buffer=buffer*64+assert(map[letter])
   bits=bits+6
   if bits>=8 then
    bits=bits-8
    bytes[#bytes+1]=string.char(math.floor(buffer/2^bits))
    buffer=buffer%2^bits
   end
  end
 end
 return table.concat(bytes)
end
return function()
 local changed=false
 local ok,err=pcall(function()
  checkBooth()
  local timer=backup(905,'Rotation')
  assert(timer==rotation or timer==swells,'Rotation changed. Check the live show.')
  local old=backup(930,'Before')
  local component=o('Plugin 930'):Ptr(1)
  if old==venue then assert(not component.SyntaxError,'Check controller syntax');return end
  assert(old==previous or old==firstBank,'Check the installed DJ Bridge controller before upgrading')
  assert(load(venue,'DJ Bridge Build Up'))
  checkBooth()
  changed=old
  component.FileContent=venue
  assert(backup(930,'After')==venue and not component.SyntaxError,'Controller verification failed')
 end)
 if not ok then
  if changed then
   o('Plugin 930'):Ptr(1).FileContent=changed
   assert(backup(930,'Restored')==changed,'Use the controller backup before starting')
  end
  Printf('Build Up installation stopped. '..tostring(err))
  return
 end
 Printf('Build Up ready. Save the club show, then test Build Up and Resume.')
end
