const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DjayReader, DjayOnAir, parseNowPlaying, decodeDjayHistory } = require('../dist/main/djay-reader');

test('startup, atomic file replacement, incomplete writes and duplicate song rewrites', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-djay-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'NowPlaying.txt');
  const write = text => { fs.writeFileSync(file + '.next', text); fs.renameSync(file + '.next', file); };
  write('Title: Old\nArtist: A');
  const reader = new DjayReader(file);
  assert.equal(reader.read(), null);
  write('Title: Old\nArtist: A');
  assert.equal(reader.read(), null);
  write('Title: Broken');
  assert.equal(reader.read(), null);
  write('\ufeffTitle: New: edit\r\nArtist: B\r\nAlbum: LP\r\nTime: 03:25');
  const track = reader.read();
  assert.equal(track.title, 'New: edit'); assert.equal(track.artist, 'B');
  write('Title: New: edit\nArtist: B');
  assert.deepEqual(reader.read(), track);
  assert.equal(parseNowPlaying('Time: 03:25\n', 100), null);
});

const start = 1750000000000;
function track(title, at) { return {title, artist: 'A', playedAt: new Date(at).toISOString()}; }

test('requires fresh correct-channel A9 reports for two seconds, one change per history event', () => {
  for (const deck of [1, 2]) {
    const channel = deck + 1;
    const song = track('One', start);
    const gate = new DjayOnAir(t => ({...t, deck, started: start}), start - 100);
    assert.equal(gate.update(song,start,[5-channel],true), null);
    assert.equal(gate.update(song,start+1000,[channel],true), null);
    assert.equal(gate.update(song,start+2100,[],false), null);
    assert.equal(gate.update(song,start+4000,[2,3],true), null);
    assert.equal(gate.update(song,start+6000,[2,3],true), deck);
    assert.equal(gate.update(song,start+9000,[channel],true), null);
    assert.equal(gate.update(track('One',start+12000),start+12000,[channel],true),null);
    assert.equal(gate.update(track('One',start+12000),start+16000,[channel],true),null);
  }
});

test('uncorrelated, earlier-session, expired and unknown-format history never change lights', () => {
  const t = track('Preview',start);
  for (const result of [null,{...t,deck:1,started:start-2000}]) {
    const g = new DjayOnAir(()=>result,start-1);
    for(const delta of [0,3000,120000]) assert.equal(g.update(t,start+delta,[2,3],true),null);
  }
  assert.equal(decodeDjayHistory(Buffer.alloc(120)),null);
});

test('decodes supported djay 6 history fields and rejects unknown deck codes', () => {
  const stamp=Buffer.alloc(8);stamp.writeDoubleLE(start/1000-978307200);
  const blob=Buffer.concat([Buffer.from([84,83,65,70,3,0,3,0]),Buffer.from('\x08Mix edit\0\x08title\0\x08DJ\0\x08artist\0\x2d\x08deckNumber\0\x30\0\0'),stamp,Buffer.from('\x08startTime\0')]);
  const mark=blob.indexOf(Buffer.from('\x08deckNumber'))-1;
  for (const deck of [1,2]) {
    blob[mark]=0x2c+deck;
    assert.deepEqual(decodeDjayHistory(blob),{title:'Mix edit',artist:'DJ',deck,started:start});
  }
  blob[mark]=3; assert.equal(decodeDjayHistory(blob),null);
});
