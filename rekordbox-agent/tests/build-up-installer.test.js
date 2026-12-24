const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require('fengari');
const read = file => fs.readFileSync(path.join(__dirname, '../resources/lighting', file), 'utf8');
const xml = read('Install DJ Bridge Build Up.xml');
const blocks = [...xml.matchAll(/<Block Base64="([^"]+)"/g)].map(m => Buffer.from(m[1], 'base64'));
assert.equal(blocks.length, Number(xml.match(/FileContent Size="(\d+)"/)[1]));
const script = Buffer.concat(blocks).toString();
const [previous, venue, rotation, swells, firstBank] = [...script.matchAll(/\[====\[([\s\S]*?)\]====\]/g)].map(m => m[1]);
const hash = str => require('node:crypto').createHash('sha256').update(str).digest('hex');
test('the bank upgrades the deployed booth with 5% haze and verified rotation controllers', () => {
  assert.equal(hash(previous), '320950b6c25d76238a04148d4b713b7e6154700f6d1f7a83b0382162cac54e98');
  assert.equal(hash(firstBank), 'c83fa9985503041f282a6950de2cd3ce938abdadd7b4286f74d7749b373cc1b3');
  assert.equal(hash(rotation), 'e508eb2847550b091064317daa12cebcfdd4cd7ae50080fb14818d84d4049f13');
  assert.equal(hash(swells), '866e10ff4d740e58ef4fc953397a4584052013b0d21249f02a7a87230caf69be');
  assert.equal(venue, read('GaslightBridge.lua').replace('local CLUB_HAZE_PERCENT=7','local CLUB_HAZE_PERCENT=5'));
});
function encode(source) {
  const data = Buffer.from(source);
  const out = [];
  for (let i = 0; i < data.length; i += 1024) {
    out.push('<Block Base64="' + data.subarray(i, i+1024).toString('base64') + '"/>');
  }
  return out.join('');
}
const rig = `
local before=[===[${previous}]===]
local after=[===[${venue}]===]
local files={[905]=[===[${encode(swells)}]===],[930]=[===[${encode(previous)}]===]}
local fresh=[===[${encode(venue)}]===]
local report,readback,broken,level,playing,exports='',nil,false,0,false,{}
local component={FileContent=before}
local objects={
 ['Master 2.1']={GetFader=function()return level end},
 ['Master 3.4']={Name='A9 Club BPM'}
}
for _,n in ipairs({101,102,103,114,160,696,697,698,699})do
 objects['Sequence '..n]={HasActivePlayback=function()return n==160 and playing end}
end
local members={{8,13,14,29,42,43,44,45},{9,10,11,12,15,16,28,30,31,32,33,34},{39,40,41},
 {0,1,2,3,4,5,6,7},{21,22,23,24,25,26,35,36},{17,18,19,20},{46,47,48,49,50,51,52,53,54,55,56},{37,38}}
for n,name in ipairs({'Stage Movers','Dance Movers','Garage Movers','Up Stage PARs','Down Stage PARs','Side PARs','Bar PARs','Dedicated Strobes'})do
 local selection={}
 for _,k in ipairs(members[n])do table.insert(selection,1,{sf_index=k}) end
 objects['Group '..n]={Name=name,Get=function(_,key)if key=='MODE' then return 'Scaling' end return selection end}
end
for _,id in ipairs({905,930})do
 objects['Plugin '..id]={Name=id==930 and 'DJ BRIDGE CLUB' or 'Rotation',Count=function()return 1 end,
  Ptr=function(_,n)assert(n==1 and id==930);return component end,
  Export=function(_,dir,file)
   exports[#exports+1]=file
   readback=id==930 and component.FileContent==after and (broken and '' or fresh) or files[id]
   return true
  end}
end
function GetPath()return 'plugins' end
function ObjectList(s)return {objects[s]} end
function Root()return {ManetSocket={Showfile='Gaslight_Club_Live.show',Get=function()return 'CWXT-E9A9VF8LTU' end}}end
function Printf(s)report=s end
io={open=function()return{read=function()return readback end,close=function()end}end}
local install=(function()
${script}
end)()
`;
function run(check) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    if (lauxlib.luaL_dostring(state, to_luastring(rig + check)) !== lua.LUA_OK) {
      assert.fail(to_jsstring(lua.lua_tostring(state, -1)));
    }
  } finally { lua.lua_close(state); }
}
test('exact installer checks both backups, verifies the update, and permits a second check', () => run(`
 install()
 assert(report:match('Build Up ready') and component.FileContent==after,report)
 assert(#exports==3 and exports[1]:match('Rotation') and exports[2]:match('Before') and exports[3]:match('After'))
 report='';install()
 assert(report:match('Build Up ready') and #exports==5,report)
`));
test('active show, changed patch and different controller all prevent installation', () => run(`
 local function blocked()
  report='';install()
  assert(report:match('stopped') and component.FileContent==before,report)
 end
 level=100;blocked();level=0;playing=true;blocked();playing=false
 local g=objects['Group 3']:Get('SELECTIONDATA')
 g[1].sf_index=90;blocked();g[1].sf_index=41
 assert(#exports==0)
 files[930]='different';blocked();assert(#exports==2)
`));
test('1.14.11 booth can upgrade and a failed write restores exactly its original controller', () => run(`
 local installed=[===[${firstBank}]===]
 component.FileContent=installed;files[930]=[===[${encode(firstBank)}]===]
 broken=true;install()
 assert(report:match('stopped') and component.FileContent==installed and exports[4]:match('Restored'),report)
 broken=false;install()
 assert(report:match('Build Up ready') and component.FileContent==after,report)
`));
test('failed controller verification restores the prior Disco Ball controller', () => run(`
 broken=true;install()
 assert(report:match('stopped') and component.FileContent==before and exports[4]:match('Restored'),report)
`));
