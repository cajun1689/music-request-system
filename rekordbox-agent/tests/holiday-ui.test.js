const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('src/renderer/index.html', 'utf8');
const script = html.split('<script>')[1].split('</script>')[0];
const queueCode = script.slice(script.indexOf('var currentRequestTab'), script.indexOf('    if (bridge) {\n      bridge.onMainLog'));
const quote = {
  eventId: 'gaslight-residency', holidayNight: '2026-12-31',
  requestId: '74d7ab87-bbca-4603-943e-62319d64b46e',
  songTitle: 'New Year', artistName: 'Artist', status: 'pending',
  paymentStatus: 'pending_verification', tipAmount: 3.25,
};
const event = {
  genreVotes: { hip_hop: 5, total: 5 },
  tipLadder: { name: 'New Year’s Eve', night: quote.holidayNight, minimumCents: 550 },
};

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function node(tag) {
  return {
    tag, style: {}, children: [],
    get childElementCount() { return this.children.length; },
    set innerHTML(value) { this.children = []; this.textContent = value; },
    appendChild(child) { this.children.push(child); },
    addEventListener(type, fn) { this[type] = fn; },
    querySelectorAll(type) {
      return this.children.flatMap(child => [child, ...child.querySelectorAll(type)])
        .filter(child => child.tag === type || child.className === type);
    },
  };
}

function panel() {
  const ids = {}, calls = [], toasts = [];
  const el = id => {
    assert.ok(html.includes('id="' + id + '"'), 'Missing ' + id);
    return ids[id] ??= node(id);
  };
  const bridge = {
    async fetchRequests() { calls.push('requests'); return [quote]; },
    async fetchEventStatus() { calls.push('status'); return event; },
    async approveVenmoRequest(...args) { calls.push(args); return false; },
  };
  const context = {
    bridge, el, document: { createElement: node, querySelectorAll: () => [] },
    showToast: message => toasts.push(message), setInterval() {},
  };
  vm.runInNewContext(queueCode, context);
  const items = name => el('requests-list').querySelectorAll(name);
  return { el, bridge, calls, toasts, context, items, refresh: el('btn-refresh-requests').click };
}

test('initial load in either order renders current votes and the original quote even below the new minimum', async () => {
  new vm.Script(script);
  assert.match(script, /loadStatus\(\);\s*refreshRequests\(\);/);
  for (const first of ['loadRequests', 'loadEventStatus']) {
    const ui = panel();
    await ui.context[first]();
    assert.equal(ui.items('btn-approve-venmo').length, 0);
    await ui.context[first === 'loadRequests' ? 'loadEventStatus' : 'loadRequests']();
    assert.equal(ui.el('genre-total').textContent, '5 votes');
    assert.match(ui.el('tip-ladder').textContent, /New Year’s Eve.*\$5\.50/);
    assert.match(ui.items('request-tip unverified')[0].textContent, /\$3\.25 unverified/);
    assert.match(ui.el('tip-ladder').textContent, /Check Venmo first. Approve confirms payment and queues the song./);
    assert.deepEqual(ui.items('button').map(b => b.textContent), ['Approve $3.25', 'Veto']);
    assert.deepEqual(ui.calls.sort(), ['requests', 'status']);
  }
});

test('only matching requests get combined Venmo approval, verified and regular songs still get ordinary approval', async () => {
  const ui = panel();
  await ui.context.loadEventStatus();
  for (const diff of [
    { eventId: 'elsewhere' }, { holidayNight: '2026-10-31' }, { songTitle: '  ' },
    { paymentStatus: 'unpaid' }, { paymentStatus: 'rejected' }, { paymentReference: 'ref' },
    { stripePaymentAttemptId: 'pending' }, { paidAt: 'yesterday' }, { paymentFailureReason: 'refunded' },
    { tipAmount: 0 }, { tipAmount: 3.235 }, { tipAmount: 501 },
  ]) {
    ui.context.renderRequests([{ ...quote, ...diff }]);
    assert.deepEqual(ui.items('button').map(b => b.textContent), ['Veto'], JSON.stringify(diff));
  }
  ui.context.renderRequests([{ ...quote, holidayNight: undefined }]);
  assert.equal(ui.items('btn-approve').length, 1);
  ui.context.renderRequests([{ ...quote, paymentStatus: 'verified' }]);
  assert.deepEqual(ui.items('button').map(b => b.textContent), ['Approve', 'Veto']);
  assert.equal(ui.items('btn-approve-venmo').length, 0);
  ui.context.currentRequestTab = 'approved';
  ui.context.renderRequests([{ ...quote, status: 'approved' }]);
  assert.deepEqual(ui.items('button').map(b => b.textContent), ['Veto']);
  ui.context.renderRequests([{ ...quote, status: 'approved', paymentStatus: 'verified' }]);
  assert.equal(ui.items('btn-played').length, 1);
});

test('double clicks and refresh during approval cannot submit twice and false does not indicate success', async () => {
  const ui = panel();
  await ui.context.refreshRequests();
  const choice = deferred();
  ui.bridge.approveVenmoRequest = (...args) => { ui.calls.push(args); return choice.promise; };
  const old = ui.items('btn-approve-venmo')[0];
  const wait = old.click();
  await old.click();
  assert.equal(ui.items('btn-approve-venmo')[0].textContent, 'Approving…');
  ui.context.renderRequests([quote]);
  assert.ok(ui.items('button').every(b => b.disabled));
  await ui.items('btn-approve-venmo')[0].click();
  choice.resolve(false);
  await wait;
  assert.deepEqual(ui.calls, ['requests', 'status', [quote.requestId, 325], 'requests', 'status']);
  assert.match(ui.toasts[0], /unconfirmed/);
  assert.equal(ui.items('btn-approve-venmo')[0].disabled, false);
});

test('one click confirms payment and queues the exact song, refreshing both queue and ladder', async () => {
  const ui = panel();
  await ui.refresh();
  ui.bridge.approveVenmoRequest = async (...args) => { ui.calls.push(args); return true; };
  ui.bridge.fetchRequests = async () => {
    ui.calls.push('requests');
    return [{ ...quote, status: 'approved', paymentStatus: 'verified' }];
  };
  ui.bridge.fetchEventStatus = async () => {
    ui.calls.push('status');
    return { ...event, tipLadder: { ...event.tipLadder, minimumCents: 600 } };
  };
  const button = ui.items('btn-approve-venmo')[0];
  await button.click();
  await button.click({ detail: 2 });
  await button.click();
  assert.deepEqual(ui.calls, ['requests', 'status', [quote.requestId, 325], 'requests', 'status']);
  assert.equal(ui.toasts.at(-1), 'Payment confirmed and song approved.');
  assert.match(ui.el('tip-ladder').textContent, /\$6\.00/);
  assert.equal(ui.el('tab-pending').textContent, 'Pending (0)');
  assert.equal(ui.el('tab-approved').textContent, 'Approved (1)');
  assert.equal(ui.items('btn-approve-venmo').length, 0);
  ui.context.currentRequestTab = 'approved';
  ui.context.renderRequests(ui.context.requestsCache);
  assert.equal(ui.items('request-tip verified').length, 1);
  assert.equal(ui.items('btn-played').length, 1);
});

test('stale 409 and permission errors refresh both sources and never expose raw IPC errors', async () => {
  for (const code of [409, 403, 500]) {
    const ui = panel();
    await ui.context.refreshRequests();
    ui.bridge.approveVenmoRequest = async () => { throw new Error('Error invoking remote method secret ' + code); };
    ui.bridge.fetchEventStatus = async () => { ui.calls.push('status'); return { genreVotes: {} }; };
    await ui.items('btn-approve-venmo')[0].click();
    assert.deepEqual(ui.calls, ['requests', 'status', 'requests', 'status']);
    assert.equal(ui.items('btn-approve-venmo').length, 0);
    assert.ok(ui.el('tip-ladder').hidden);
    assert.match(ui.toasts[0], code === 409 ? /changed/ : code === 403 ? /connection/ : /Venmo/);
    assert.doesNotMatch(ui.toasts[0], /secret|remote method|[45]\d\d/);
  }
});

test('late queue and status responses cannot restore stale payment controls', async () => {
  const ui = panel();
  const rows = deferred(), status = deferred();
  ui.bridge.fetchRequests = () => rows.promise;
  ui.bridge.fetchEventStatus = () => status.promise;
  const old = ui.context.refreshRequests();
  ui.bridge.fetchRequests = async () => [{ ...quote, paymentStatus: 'verified' }];
  ui.bridge.fetchEventStatus = async () => ({ genreVotes: { total: 0 } });
  await ui.refresh();
  rows.resolve([quote]); status.resolve(event);
  await old;
  assert.ok(ui.el('tip-ladder').hidden);
  assert.equal(ui.items('request-tip verified').length, 1);
  assert.equal(ui.el('genre-total').textContent, '0 votes');
});
