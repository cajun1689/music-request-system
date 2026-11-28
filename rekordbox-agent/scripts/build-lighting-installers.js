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
  const parts = blocks(installer);
  const xml = '<?xml version="1.0" encoding="utf-8"?><GMA3 DataVersion="2.4.2.2"><UserPlugin Name="' + title + '"><ComponentLua Name="' + component + '"><FileContent Size="' + parts.length + '">' + parts.map(b => '<Block Base64="' + b + '"/>').join('') + '</FileContent></ComponentLua></UserPlugin></GMA3>';
  fs.writeFileSync(path.join(root, title + '.xml'), xml);
}
writeInstaller('Install DJ Bridge Fog Burst', 'Install Fog Burst', 'FogBurstInstall.lua');
writeInstaller('Install DJ Bridge Early Clean', 'Connect Early Clean', 'EarlyCleanBridgeInstall.lua');
