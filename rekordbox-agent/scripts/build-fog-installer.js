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
const installer = 'local install=(function()\n' + read('FogBurstInstall.lua') + '\nend)()\nreturn function()\ninstall([====[' + bridge + ']====],"' + blocks(bridge).join(':') + '")\nend';
const parts = blocks(installer);
const xml = '<?xml version="1.0" encoding="utf-8"?><GMA3 DataVersion="2.4.2.2"><UserPlugin Name="Install DJ Bridge Fog Burst"><ComponentLua Name="Install Fog Burst"><FileContent Size="' + parts.length + '">' + parts.map(b => '<Block Base64="' + b + '"/>').join('') + '</FileContent></ComponentLua></UserPlugin></GMA3>';
fs.writeFileSync(path.join(root, 'Install DJ Bridge Fog Burst.xml'), xml);
