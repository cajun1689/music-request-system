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
function setup({ config = {}, row = {}, event = {}, result = {}, rejectPost = false } = {}) {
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
      if (method === "GET" && url === baseUrl + path + "/requests?status=pending") return Response.json([request]);
      if (method === "POST" && url === baseUrl + path + "/review-request") {
        return rejectPost
          ? Response.json({ error: "The payment changed." }, { status: 409 })
          : Response.json({ ...request, paymentStatus: "verified", ...result });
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
  return { calls, writes, settings, verify: confirm => api.verifyVenmoTip(requestId, 300, confirm) };
}

test("confirming a locked $3 quote at a $5 minimum verifies just that payment, leaving approval separate", async () => {
  const { verify, calls, writes } = setup();
  let prompts = 0;
  assert.equal(await verify(async item => {
    prompts++;
    assert.equal(item.requestId, requestId);
    assert.equal(item.tipAmount, 3);
    assert.equal(item.songTitle, "Test Song");
    assert.equal(item.status, "pending");
    assert.equal(item.paymentStatus, "pending_verification");
    assert.deepEqual(calls.map(c => c.url).sort(), [baseUrl + path, baseUrl + path + "/requests?status=pending"]);
    assert.equal(writes().length, 0);
    return true;
  }), true);
  assert.equal(prompts, 1);
  assert.equal(writes().length, 1);
  const [post] = writes();
  assert.equal(post.method, "POST");
  assert.equal(post.url, baseUrl + path + "/review-request");
  assert.equal(post.headers["x-push-token"], "test-only");
  assert.deepEqual(JSON.parse(post.body), { requestId, verifyVenmoTipCents: 300 });
});

test("canceling Venmo confirmation sends no write", async () => {
  const { verify, writes } = setup();
  let prompts = 0;
  assert.equal(await verify(async () => { prompts++; return false; }), false);
  assert.equal(prompts, 1);
  assert.equal(writes().length, 0);
});

for (const [reason, changes] of [
  ["changed amount", { row: { tipAmount: 4 } }],
  ["different request", { row: { requestId: "another" } }],
  ["different holiday", { row: { holidayNight: "2026-10-31" } }],
  ["no active ladder", { event: { tipLadder: undefined } }],
  ["another event on the request", { row: { eventId: "other" } }],
  ["another event configured", { config: { eventId: "other" } }],
  ["no credential", { config: { pushToken: "" } }],
  ["rejected payment", { row: { paymentStatus: "rejected" } }],
  ["no longer pending", { row: { status: "vetoed" } }],
  ["missing song", { row: { songTitle: "" } }],
  ["provider reference", { row: { paymentReference: "external-checkout" } }],
  ["Stripe attempt", { row: { stripePaymentAttemptId: "external-attempt" } }],
]) {
  test("Venmo verification blocks " + reason + " before prompting or writing", async () => {
    const { verify, writes, calls } = setup(changes);
    let prompts = 0;
    await assert.rejects(verify(async () => { prompts++; return true; }), changes.config ? /403/ : /409/);
    if (changes.config) assert.equal(calls.length, 0);
    assert.equal(prompts, 0);
    assert.equal(writes().length, 0);
  });
}

test("a payment conflict after confirmation is surfaced without another POST", async () => {
  const { verify, writes } = setup({ rejectPost: true });
  await assert.rejects(verify(async () => true), /409/);
  assert.equal(writes().length, 1);
});

test("changing venues during the confirmation dialog prevents the write", async () => {
  const { verify, writes, settings } = setup();
  await assert.rejects(verify(async () => {
    settings.eventId = "other";
    return true;
  }), /403/);
  assert.equal(writes().length, 0);
});

test("a successful HTTP response with the wrong receipt cannot confirm this tip", async () => {
  const { verify, writes } = setup({ result: { requestId: "another" } });
  await assert.rejects(verify(async () => true), /409/);
  assert.equal(writes().length, 1);
});
