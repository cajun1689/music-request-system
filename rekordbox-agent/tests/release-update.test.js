const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ensureFeed, verifyFeed } = require('../scripts/release-update');

test('production package has a public updater feed, previews stay isolated', t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bridge-test-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const root = path.join(dir,'Contents','Resources');
  fs.mkdirSync(root,{recursive:true});
  const file = path.join(root,'app-update.yml');
  ensureFeed(dir,'com.casperrequests.dj-bridge.preview');
  assert.equal(fs.existsSync(file),false);
  assert.throws(() => verifyFeed(dir));
  ensureFeed(dir,'com.casperrequests.dj-bridge');
  verifyFeed(dir);
  const good = fs.readFileSync(file, 'utf8');
  for(const bad of [good.replace('music-request-system','different'), good+'private: true\n',good+'channel: beta\n']) {
    fs.writeFileSync(file,bad);
    ensureFeed(dir,'com.casperrequests.dj-bridge');
    assert.throws(() => verifyFeed(dir));
  }
});
