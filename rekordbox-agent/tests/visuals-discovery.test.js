const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeMac, parseBoothBeacon, verifyBoothBeacon } = require('../dist/main/visuals-discovery');

const network = { name: 'en8', address: '10.77.1.79', netmask: '255.255.255.0', broadcast: '10.77.1.255' };
const lease = { network, consoleAddress: '10.77.1.241', generation: 1, track: 0, bpm: null };
const pc = '10.77.1.86', mac = '08:aa:bb:cc:dd:ee', other = '08:aa:bb:cc:dd:ef';
const beacon = (address = pc, hardware = mac) => Buffer.from(`FNMVIS1|${address}|${hardware}`);
const row = (iface = 'en8', hardware = mac, address = pc) =>
  `? (${address}) at ${hardware} on ${iface} ifscope [ethernet]`;
const check = (lookup, active = lease) => verifyBoothBeacon(beacon(), pc, 9160, active, mac, lookup);

test('MAC preferences accept unicast formats and a blank opt-out', () => {
  for (const input of [mac, '08-AA-BB-CC-DD-EE', '08aaBbccDdEe', '  ' + mac + '  ']) {
    assert.equal(normalizeMac(input), mac);
  }
  assert.equal(normalizeMac(''), '');
  assert.equal(normalizeMac('02:00:00:00:00:05'), '02:00:00:00:00:05');
  for (const input of [null, undefined, 123, {}, [], '000000000000', '020000000000', 'FFFFFFFFFFFF',
    '01:00:5E:00:00:01', '09-AA-BB-CC-DD-EE', '8:aa:bb:cc:dd:ee', '08-aa:bb:cc:dd:ee',
    mac + ':00', '08:aa:bb:cc:dd:ex', '08aa.bbcc.ddee']) assert.throws(() => normalizeMac(input));
});

test('exact beacon bytes, source, port, saved MAC and subnet are required before lookup', async () => {
  assert.ok(parseBoothBeacon(beacon(), pc, 9160, lease, '08-AA-BB-CC-DD-EE'));
  let lookups = 0;
  const high = beacon(); high[0] |= 128; // ASCII decoding alone would lose this bit.
  const invalid = [
    [high], [Buffer.concat([beacon(), Buffer.from('\n')])], [Buffer.concat([beacon(), Buffer.alloc(1)])],
    [beacon().subarray(1)], [beacon(pc, mac.toUpperCase())], [beacon(pc, other)],
    [beacon('10.77.1.87')], [beacon(), pc, 9159], [beacon(), pc, 9160, lease, ''],
    [beacon(), pc, 9160, lease, 'invalid'], [beacon(), pc, 9160, lease, other],
    [beacon(), pc, 9160, null], [beacon(), pc, 9160, { ...lease, consoleAddress: '10.77.2.241' }],
  ];
  for (const address of ['10.77.1.0', network.address, network.broadcast, lease.consoleAddress,
    '10.77.2.86', '127.0.0.1', '10.77.1.086', '8.8.8.8', '-a', 'localhost', pc + '\n']) {
    invalid.push([beacon(address), address]);
  }
  for (const [data, source = pc, port = 9160, active = lease, expected = mac] of invalid) {
    assert.equal(await verifyBoothBeacon(data, source, port, active, expected, () => { lookups++; return row(); }), false);
  }
  assert.equal(lookups, 0);
});

test('macOS neighbor must match the exact adapter and address, including omitted hex zeroes', async () => {
  let requested;
  assert.ok(await check(async ip => {
    requested = ip;
    return [row('en0', other), row('en8', '8:AA:bb:cc:dd:ee'), row('en8', other, '10.77.1.87')].join('\n');
  }));
  assert.equal(requested, pc);
  for (const line of [row('en80'), row('en0'), row('en8', other), row('en8', '(incomplete)'),
    row('en8', mac, '10.77.1.186'), row('en8', '008:aa:bb:cc:dd:ee'), row() + '\n' + row('en8', other),
    row('en0') + '\n' + row('en8', other), '', pc + ' (no entry)']) {
    assert.equal(await check(() => line), false, line);
  }
});

test('Linux ARP table and BSD-style rows require a complete Ethernet entry on the correct interface', async () => {
  const linux = { ...lease, network: { ...network, name: 'eth1' } };
  const table = 'Address HWtype HWaddress Flags Mask Iface\n';
  assert.ok(await check(() => table + pc + ' ether ' + mac + ' C     eth1\n', linux));
  assert.ok(await check(() => '? (' + pc + ') at ' + mac + ' [ether] on eth1', linux));
  assert.equal(await check(() => pc + ' ether ' + mac + ' C eth10', linux), false);
  assert.equal(await check(() => pc + ' ether ' + mac + ' I eth1', linux), false);
});

test('missing neighbor, failed lookup and interface change during lookup keep discovery inactive', async () => {
  assert.equal(await check(async () => { throw new Error('arp unavailable'); }), false);
  assert.equal(await check(() => null), false);
  const changed = { ...lease, network: { ...network } };
  assert.equal(await check(async () => { changed.network.name = 'en1'; return row(); }, changed), false);
});
