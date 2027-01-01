const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const apiFile = require.resolve("../dist/main/api-client.js");
const source = fs.readFileSync(apiFile, "utf8");
const baseUrl = "https://bridge.invalid";
const eventId = "gaslight-residency";
const requestId = "original-quote";
const night = "2026-12-31";
const path = "/events/" + eventId;

// The compiled client runs with the real credential helpers. Both Electron's
// fetch and the global fallback are isolated from the network.
function setup({ config = {}, row = {}, event = {}, result = {}, rejectPost = false, switchVenue = false } = {}) {
  const settings = { eventId, pushToken: "test-only", sourceId: "test", ...config };
  const request = {
    eventId, requestId, songTitle: "Test Song", artistName: "Artist", status: "pending",
    paymentStatus: "pending_verification", tipAmount: 3, holidayNight: night, ...row,
  };
  const venue = {
    eventId, isActive: true, venmoHandle: "test", tipLadder: { night, name: "New Year’s Eve", minimumCents: 500 },
    ...event,
  };
  const calls = [];
  const net = {
    async fetch(url, options = {}) {
      const method = options.method || "GET";
      calls.push({ method, url, headers: options.headers, body: options.body });
      if (method === "GET" && url === baseUrl + path) return Response.json(venue);
      if (method === "GET" && url === baseUrl + path + "/requests?status=pending") {
        if (switchVenue) settings.eventId = "other";
        return Response.json(request.status === "approved" ? [] : [request]);
      }
      if (method === "POST" && url === baseUrl + path + "/review-request") {
        if (rejectPost) return Response.json({ error: "The payment changed." }, { status: 409 });
        Object.assign(request, { status: "approved", paymentStatus: "verified" }, result);
        return Response.json(request);
      }
      throw new Error("Unexpected call " + method + " " + url);
    },
  };
  const imports = {
    electron: { net },
    "./config-store": { getApiBaseUrl: () => baseUrl, getConfig: () => settings },
    "./bridge-auth": require("../dist/main/bridge-auth.js"),
    "./logger": { info() {}, warn() {}, error() {} },
  };
  const api = {};
  vm.runInNewContext(source, {
    exports: api,
    require(name) {
      assert.ok(Object.hasOwn(imports, name), "Unexpected client dependency " + name);
      return imports[name];
    },
    fetch: async () => { throw new Error("Network fallback forbidden in test"); },
  }, { filename: apiFile });
  const writes = () => calls.filter(c => c.method !== "GET");
  return { calls, writes, approve: () => api.approveVenmoRequest(requestId, 300) };
}

test("one approval honors the locked $3 quote at a $5 minimum and verifies payment in the same POST", async () => {
  const { approve, calls, writes } = setup();
  assert.equal(await approve(), true);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.slice(0, 2).map(c => c.url).sort(), [baseUrl + path, baseUrl + path + "/requests?status=pending"]);
  assert.equal(writes().length, 1);
  const [post] = writes();
  assert.equal(post.method, "POST");
  assert.equal(post.url, baseUrl + path + "/review-request");
  assert.equal(post.headers["x-push-token"], "test-only");
  assert.deepEqual(JSON.parse(post.body), { requestId, approveVenmoTipCents: 300 });
});

test("a second click after approval finds no pending request and cannot send another POST", async () => {
  const { approve, writes } = setup();
  assert.equal(await approve(), true);
  await assert.rejects(approve(), /409/);
  assert.equal(writes().length, 1);
});

for (const [reason, changes] of [
  ["changed amount", { row: { tipAmount: 4 } }],
  ["different request", { row: { requestId: "another" } }],
  ["different holiday", { row: { holidayNight: "2026-10-31" } }],
  ["no active ladder", { event: { tipLadder: undefined } }],
  ["another event on the request", { row: { eventId: "other" } }],
  ["another event configured", { config: { eventId: "other" } }],
  ["no credential", { config: { pushToken: "" } }],
  ["verified payment", { row: { paymentStatus: "verified" } }],
  ["prior payment timestamp", { row: { paidAt: "2027-01-01T08:00:00Z" } }],
  ["failed payment", { row: { paymentFailureReason: "declined" } }],
  ["rejected payment", { row: { paymentStatus: "rejected" } }],
  ["no longer pending", { row: { status: "vetoed" } }],
  ["missing song", { row: { songTitle: "" } }],
  ["provider reference", { row: { paymentReference: "external-checkout" } }],
  ["Stripe attempt", { row: { stripePaymentAttemptId: "external-attempt" } }],
]) {
  test("combined approval blocks " + reason + " before writing", async () => {
    const { approve, writes, calls } = setup(changes);
    await assert.rejects(approve(), changes.config ? /403/ : /409/);
    if (changes.config) assert.equal(calls.length, 0);
    assert.equal(writes().length, 0);
  });
}

test("a payment conflict at approval is surfaced without another POST", async () => {
  const { approve, writes } = setup({ rejectPost: true });
  await assert.rejects(approve(), /409/);
  assert.equal(writes().length, 1);
});

test("changing venues during the pending request check prevents the write", async () => {
  const { approve, writes } = setup({ switchVenue: true });
  await assert.rejects(approve(), /403/);
  assert.equal(writes().length, 0);
});

for (const [reason, result] of [
  ["wrong receipt", { requestId: "another" }],
  ["payment verified but song still pending", { status: "pending" }],
  ["song approved but tip unverified", { paymentStatus: "pending_verification" }],
  ["mismatched amount", { tipAmount: 5 }],
]) {
  test("a 200 response cannot confirm combined approval with " + reason, async () => {
    const { approve, writes } = setup({ result });
    await assert.rejects(approve(), /409/);
    assert.equal(writes().length, 1);
  });
}
