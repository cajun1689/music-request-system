-- Update the controller for the existing commissioned XT scene.
return function(source, expectedBlocks)
 local function object(addr)return ObjectList(addr)[1]end
 local path=GetPath('plugins')..'/'
 local function controllerBlocks()
  local file='DJ-Bridge-Early-Clean-Readback.xml'
  assert(Cmd('Export Plugin 930 "'..file..'" /Overwrite /NC')=='OK')
  local f=assert(io.open(path..file,'rb'));local xml=f:read('*a');f:close()
  local blocks={};for b in xml:gmatch('<Block%s+Base64="([^"]+)"')do blocks[#blocks+1]=b end
  assert(#blocks>0);return table.concat(blocks,':')
 end
 local ok,result=pcall(function()
  local station=Root().ManetSocket
  assert(station:Get('HOSTNAME')=='CWXT-E9A9VF8LTU' and station.Showfile=='Gaslight_Club_Live','Open the Gaslight club show on the booth XT')
  local scene=assert(object('Sequence 697'),'Install the Early Clean scene first')
  assert(scene.Name=='EARLY CLEAN - SHEHDS' and scene.SpeedMaster=='A9 Club BPM' and object('Sequence 697 Cue 1'))
  assert(object('Macro 9563.1').Command=="Plugin 930 'manual_early_clean'",'Early Clean button differs')
  local controller=assert(object('Plugin 930'));assert(controller.Name=='DJ BRIDGE CLUB')
  local current=controllerBlocks()
  if current==expectedBlocks then return 'already installed and verified' end
  -- Fingerprint of the native export after the touchscreen scene was commissioned.
  local hash=2166136261
  for i=1,#current do hash=((hash ~ current:byte(i))*16777619)&0xffffffff end
  assert(#current==21491 and hash==0x8420a4b8,'Existing controller has other edits')
  assert(not object('Sequence 699'):HasActivePlayback(),'Wait until the fog burst finishes')
  assert(load(source),'Invalid new controller')
  controller:Ptr(1).FileContent=source
  assert(controllerBlocks()==expectedBlocks,'Saved controller differs from the supplied source')
  return 'Early Clean remote control verified'
 end)
 local text=(ok and 'PASS - ' or 'FAILED - ')..tostring(result)
 local out=assert(io.open(path..'DJ-Bridge-Early-Clean-Install.txt','w'));out:write(text);out:close()
 Printf('%s',text)
end
