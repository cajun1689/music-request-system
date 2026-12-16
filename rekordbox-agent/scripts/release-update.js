const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { build, name } = require('../package.json');

function updatePath(app) {
  return path.join(app, 'Contents', 'Resources', 'app-update.yml');
}

// Some packaging paths omit the updater metadata. Give production builds
// the same public feed even in that case, before macOS signs the bundle.
function ensureFeed(app, id) {
  if (id !== build.appId || id !== 'com.casperrequests.dj-bridge') return;
  const file = updatePath(app);
  if (!fs.existsSync(file)) {
    const { provider, owner, repo } = build.publish;
    fs.writeFileSync(file, yaml.dump({ provider, owner, repo, updaterCacheDirName: name + '-updater' }), { flag: 'wx' });
  }
}
function verifyFeed(app) {
  const feed = yaml.load(fs.readFileSync(updatePath(app), 'utf8'));
  if (!feed || feed.provider !== 'github' || feed.owner !== build.publish.owner ||
      feed.repo !== build.publish.repo || feed.token || feed.private ||
      feed.host || feed.channel || feed.updaterCacheDirName !== name + '-updater') {
    throw new Error('Missing or unexpected public DJ Bridge update feed');
  }
}
module.exports = { ensureFeed, verifyFeed };
