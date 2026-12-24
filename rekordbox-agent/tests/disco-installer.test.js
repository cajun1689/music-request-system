// Execute the exact XML payload against a simulated XT. No network or MA session.
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const {test}=require('node:test')
const {lua,lauxlib,lualib,to_luastring,to_jsstring}=require('fengari')
const read=f=>fs.readFileSync(path.join(__dirname,'../resources/lighting',f),'utf8')
const xml=read('Install DJ Bridge Disco Ball.xml')
const parts=[...xml.matchAll(/Block Base64="([^"]+)"/g)].map(m=>Buffer.from(m[1],'base64'))
assert.equal(parts.length,Number(xml.match(/FileContent Size="(\d+)"/)[1]))
const installed=Buffer.concat(parts).toString()
// The venue export is pinned to the exact pre-upgrade plugins. It must keep
// Gaslight's 5% haze setting when the generic controller ships with 7%.
const sources=[...installed.matchAll(/\[====\[([\s\S]*?)\]====\]/g)].map(m=>m[1])
assert.equal(sources.length,4)
const [previous,controller,rotation,swells]=sources
const digest=s=>require('node:crypto').createHash('sha256').update(s).digest('hex')
assert.equal(digest(previous),'0ed9ccc04c64cdd9ea0d295e535c9c40a015dc6c3810f0ddb83548286453da01')
assert.equal(digest(rotation),'e508eb2847550b091064317daa12cebcfdd4cd7ae50080fb14818d84d4049f13')
assert.equal(digest(swells),'866e10ff4d740e58ef4fc953397a4584052013b0d21249f02a7a87230caf69be')
const plug=id=>id===905?rotation:previous
// Build Up upgrades this specific deployed controller. Keep the prerequisite pinned.
const current=controller
assert.equal(digest(current),'320950b6c25d76238a04148d4b713b7e6154700f6d1f7a83b0382162cac54e98')
const encode=s=>'<Block Base64="'+Buffer.from(s).toString('base64')+'"/>'
const header=`
local patch={[202]=116,[203]=132,[204]=148,[205]=164,[208]=218,[209]=237,[211]=397,[213]=429,[214]=445,[215]=461,[216]=477,[217]=493}
local ch={[202]=111,[203]=125,[204]=139,[205]=153,[208]=199,[209]=215,[211]=359,[213]=387,[214]=401,[215]=415,[216]=429,[217]=443}
local new=[===[${current}]===]
local prev=[===[${plug(930)}]===]
local files={[905]=[===[${encode(plug(905))}]===],[930]=[===[${encode(plug(930))}]===]}
local fresh=[===[${encode(current)}]===]
local old={FileContent=prev}
local selected,writing,report,gm,buf,stored,failed=nil,false,'',0,'',nil,false
local objects={['Master 2.1']={GetFader=function()return gm end},['Plugin 931']={Name='FNM Visuals'}}
local function active()return false end
for i=101,103 do objects['Sequence '..i]={HasActivePlayback=active,OffWhenOverridden=false}end
for id,addr in pairs(patch)do objects['Fixture '..id]={Patch='1.'..addr,Name='MH'..(id-200),SubfixtureIndex=id}end
for _,id in ipairs({905,930})do
 objects['Plugin '..id]={Name=id==905 and 'UserPlugin 905' or 'DJ BRIDGE CLUB',old,Count=function()return 1 end,
 Export=function()buf=id==930 and old.FileContent==new and (failed and '' or fresh) or files[id] return true end}
end
function ObjectList(s)return {objects[s]}end
function GetPath()return 'fixtures'end
io={open=function()return{read=function()return buf end,close=function()end}end}
function GetAttributeIndex(k)return k=='Pan' and 0 or 1 end
function GetUIChannelIndex(f,a)return ch[f]+a end
function SelectionCount()return selected and 1 or 0 end
function GetUIChannelCount()return 0 end
function Root()return{ManetSocket={Showfile='Gaslight_Club_Live',Get=function()return 'CWXT-E9A9VF8LTU'end}}end
function Printf(m)report=m end
function GetPresetData(h)return{by_fixtures=stored}end
local calls={}
function Cmd(s)
 calls[#calls+1]=s
 if s=='Blind On'then writing=true;stored={}
 elseif s=='Blind Off'then writing=false
 elseif s=='ClearSelection'or s=='ClearAll'then selected=nil
 elseif s:match('^Fixture ')then assert(writing);selected=s:match('%d+');stored[selected]={}
 elseif s:match('^Attribute ')then
  assert(writing and selected)
  local key,layer,value=s:match('Attribute (%w+) At (%w+) Percent ([%d.]+)')
  local values=stored[selected];values[key]=values[key]or{{}};values[key][1][layer:lower()]=tonumber(value)
 elseif s=='Store Sequence 696 Cue 1 /NC'then
  assert(writing and not objects['Sequence 696']);local off={Name='OffCue',{}}
  objects['Sequence 696']={HasActivePlayback=active,Children=function()return{off}end}
  objects['Sequence 696 Cue 1 Part 0']={}
 elseif s:match('^Label Sequence 696')then objects['Sequence 696'].Name='DJ DISCO BALL - AIM'
 elseif s:match('^Set Sequence 696 Property "Priority" "High"')then objects['Sequence 696'].Priority='High'
 elseif s=='Delete Sequence 696 /NC'then objects['Sequence 696']=nil
 else error(s)end
 return 'OK'
end
local install=(function()
${installed}
end)()
`
function run(code){
 const L=lauxlib.luaL_newstate();lualib.luaL_openlibs(L)
 try{const status=lauxlib.luaL_dostring(L,to_luastring(header+code))
 if(status!==lua.LUA_OK)assert.fail(to_jsstring(lua.lua_tostring(L,-1)))} finally{lua.lua_close(L)}
}
test('accepts the exact zone dimmer rotation without replacing it',()=>run(`
 local known=[===[${encode(swells)}]===]
 files[905]=known
 install();assert(report:match('ready') and files[905]==known,report)
 local n=#calls
 files[905]=[===[${encode(swells+' -- unknown edit')}]===]
 install();assert(report:match('stopped') and #calls==n,report)
`))
test('verified readback, no intensity or color, no play, install twice',()=>run(`
 install();assert(report:match('ready'),report);assert(old.FileContent==new and not writing)
 local sum=0
 for id=202,217 do if patch[id] then
  local r=stored[tostring(id)]
  for _,axis in ipairs({'Pan','Tilt'})do
   assert(r[axis][1].relative==0)
   local n=math.floor(r[axis][1].absolute*16777216/100+.5)
   sum=(sum*31.0+n)%1000000007
  end
 end end
 assert(sum==71526395,tostring(sum))
 assert(tonumber(objects['Sequence 696 Cue 1 Part 0'].CueInFade)==1)
 assert(tonumber(objects['Sequence 696']:Children()[1][1].CueInFade)==2)
 local n=#calls;install();assert(report:match('ready') and #calls==n,report)
`))
test('only the verified two-second entry changes on upgrade',()=>run(`
 install();assert(report:match('ready'),report)
 local cue=objects['Sequence 696 Cue 1 Part 0']
 local off=objects['Sequence 696']:Children()[1][1]
 local n=#calls
 cue.CueInFade='2'
 off.CueInFade='3'
 install();assert(report:match('stopped') and cue.CueInFade=='2' and off.CueInFade=='3',report)
 off.CueInFade='2'
 failed=true
 install();assert(report:match('stopped') and cue.CueInFade=='2',report)
 failed=false
 cue.CueInFade='1.5'
 install();assert(report:match('stopped') and cue.CueInFade=='1.5',report)
 cue.CueInFade='2'
 install();assert(report:match('ready') and cue.CueInFade=='1' and off.CueInFade=='2',report)
 assert(#calls==n and old.FileContent==new)
`))
test('failed fade verification restores the previous entry',()=>run(`
 install();assert(report:match('ready'),report)
 local cue=objects['Sequence 696 Cue 1 Part 0']
 cue.CueInFade='2'
 local read=GetPresetData
 function GetPresetData(h)
  if cue.CueInFade=='1' then error('Readback failed') end
  return read(h)
 end
 install();assert(report:match('stopped') and cue.CueInFade=='2' and old.FileContent==new,report)
`))
for (const p of ['gm=100',"objects['Fixture 205'].Patch='2.222'","objects['Sequence 696']={Name='Other',HasActivePlayback=active}","files[905]='wrong'","files[930]='wrong'","objects['Sequence 101'].OffWhenOverridden=true","selected=12"]) test('no write if '+p,()=>run(p+";install();assert(report:match('stopped') and #calls==0 and old.FileContent==prev,report)"))
test('bad controller readback rolls back and leaves blind off',()=>run("failed=true;install();assert(report:match('stopped') and not writing and old.FileContent==prev and not objects['Sequence 696'], report)"))
