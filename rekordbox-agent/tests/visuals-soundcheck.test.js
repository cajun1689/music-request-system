const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {checkRoute, checkScene} = require('../dist/main/visuals-soundcheck');
const {decodeOSCString} = require('../dist/main/lighting-protocol');
const net = {address:'10.5.6.34',netmask:'255.255.255.192',broadcast:'10.5.6.63'};
const route = {source:net.address, destination:'10.5.6.40'};

function fixture() {
  const frames = [];
  const sock = new EventEmitter();
  sock.bind = (port, source, ok) => {
    assert.equal(port,0);assert.equal(source,net.address);ok();
  };
  sock.send = (packet,port,host,done) => {
    assert.equal(port,9160);assert.equal(host,route.destination);
    frames.push(decodeOSCString(packet,'/fnm/dj').split('|'));
    done(null);
  };
  sock.close = () => {sock.closed=true;};
  return {frames,sock};
}
test('preview soundcheck rejects an absent source or off-link, self, broadcast and subnet destinations',()=>{
  assert.throws(()=>checkRoute(route,[]));
  for(const destination of ['10.5.6.64','10.5.6.90','10.5.6.63',net.address,'10.5.6.0','127.0.0.1','8.8.8.8','']) {
    assert.throws(()=>checkRoute({...route,destination},[net]));
  }
  assert.throws(()=>checkRoute({source:'10.5.6.145',destination:'10.5.6.144'},[{...net,address:'10.5.6.145',netmask:'255.255.255.240',broadcast:'10.5.6.159'}]));
});
test('preview soundcheck emits exactly one neutral baseline and one mix then closes',async()=>{
  const {frames,sock}=fixture();
  await checkScene(route,()=>true,()=>[net],()=>sock);
  assert.ok(sock.closed);assert.equal(frames.length,2);
  assert.match(frames[0][1],/^[a-f0-9]{24}$/);
  for(const [i,frame] of frames.entries()) {
    assert.equal(frame.join('|'),'v2|'+frames[0][1]+'|'+(i+1)+'|'+i+'|126|0|0|-1|-1|-1|-1|-1');
  }
});
test('preview cannot start during live operation and cancels if connectors take over',async()=>{
  const {frames,sock}=fixture();
  await assert.rejects(checkScene(route,()=>false,()=>[net],()=>sock),/off during soundcheck/);
  assert.equal(frames.length,0);
  await assert.rejects(checkScene(route,()=>!frames.length,()=>[net],()=>sock),/off during soundcheck/);
  assert.equal(frames.length,1);assert.ok(sock.closed);
});
test('a socket error during preview cancels the test with no retry',async()=>{
  const {frames,sock}=fixture();
  sock.bind=()=>sock.emit('error',new Error('test bind error'));
  await assert.rejects(checkScene(route,()=>true,()=>[net],()=>sock),/test bind error/);
  assert.equal(frames.length,0);assert.ok(sock.closed);
});
