const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../resources/lighting');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
function blocks(text) {
  const data = Buffer.from(text);
  const result = [];
  for (let at = 0; at < data.length; at += 1024) result.push(data.subarray(at, at + 1024).toString('base64'));
  return result;
}
const bridge = read('GaslightBridge.lua');
if (bridge.includes(']====]')) throw new Error('Lua source conflicts with the installer delimiter');
function writeInstaller(title, component, script) {
  const installer = 'local install=(function()\n' + read(script) + '\nend)()\nreturn function()\ninstall([====[' + bridge + ']====],"' + blocks(bridge).join(':') + '")\nend';
  writePlugin(title, component, installer);
}
function writePlugin(title, component, installer) {
  const parts = blocks(installer);
  const xml = '<?xml version="1.0" encoding="utf-8"?><GMA3 DataVersion="2.4.2.2"><UserPlugin Name="' + title + '"><ComponentLua Name="' + component + '"><FileContent Size="' + parts.length + '">' + parts.map(b => '<Block Base64="' + b + '"/>').join('') + '</FileContent></ComponentLua></UserPlugin></GMA3>';
  fs.writeFileSync(path.join(root, title + '.xml'), xml);
}
writeInstaller('Install DJ Bridge Fog Burst', 'Install Fog Burst', 'FogBurstInstall.lua');
writeInstaller('Install DJ Bridge Early Clean', 'Connect Early Clean', 'EarlyCleanBridgeInstall.lua');

// The booth uses 5% haze. Pin its known Disco Ball and rotation sources
// separately from the default controller bundled for a fresh installation.
const disco = read('Install DJ Bridge Disco Ball.xml');
const script = Buffer.concat([...disco.matchAll(/<Block Base64="([^"]+)"/g)]
  .map(m => Buffer.from(m[1], 'base64'))).toString();
const sources = [...script.matchAll(/\[====\[([\s\S]*?)\]====\]/g)].map(m => m[1]);
if (sources.length !== 4) throw new Error('Check the venue Disco Ball installer');
const [, previous, rotation, swells] = sources;
const venue = bridge.replace('local CLUB_HAZE_PERCENT=7', 'local CLUB_HAZE_PERCENT=5');
if (!venue.includes('local CLUB_HAZE_PERCENT=5')) throw new Error('Check booth haze setting');
const firstBank = read('upgrade/BuildUp-1.14.11.lua');
const inputs = { previous, venue, rotation, swells, firstBank };
const bank = read('BuildUpInstall.lua').replace(/@(previous|venue|rotation|swells|firstBank)@/g, (_, key) => inputs[key]);
writePlugin('Install DJ Bridge Build Up', 'Install Build Up', bank);
