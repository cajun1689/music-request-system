import { handler } from "../../backend/lambdas/api/reviewRequestByToken";
import { GASLIGHT_EVENT_ID } from "../../backend/lambdas/shared/gaslightLadder";
import { docClient } from "../../backend/lambdas/shared/utils";

// Exercise the real Bridge authorization and holiday rules. Only DynamoDB is stubbed.
jest.mock("../../backend/lambdas/shared/utils", () => ({
  ...jest.requireActual("../../backend/lambdas/shared/utils"),
  docClient: { send: jest.fn() },
}));

const send = docClient.send as jest.Mock;
const requestId = "pending-song";
const pushToken = "test-event-token";

async function verify(options: {
  eventId?: string; accountMode?: string; token?: string; event?: object; request?: object; body?: object;
} = {}) {
  const { eventId = GASLIGHT_EVENT_ID, accountMode = "legacy", token = pushToken } = options;
  const pending = {
    eventId, requestId, songTitle: "Gold", holidayNight: "2026-12-31", status: "pending",
    paymentStatus: "pending_verification", tipAmount: 3, ...options.request,
  };
  send.mockImplementation(async command => {
    expect(command.constructor.name).toBe("GetCommand");
    const key = command.input.Key;
    if (key.requestId) {
      expect(key).toEqual({ eventId, requestId });
      return { Item: pending };
    }
    expect(key).toEqual({ eventId });
    return { Item: { eventId, accountMode, pushToken, isActive: true, venmoHandle: "test-venue", ...options.event } };
  });
  const response = await handler({
    headers: { "x-push-token": token }, pathParameters: { eventId },
    body: JSON.stringify({ requestId, approveVenmoTipCents: 300, ...options.body }),
  } as never, {} as never, jest.fn()) as { statusCode: number };
  return response.statusCode;
}

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date("2027-01-01T02:15:00Z"));
});

afterEach(() => {
  jest.useRealTimers();
  // A denial cannot update the request, raise the ladder, or send a transaction.
  const calls = send.mock.calls.map(([cmd]) => cmd.constructor.name);
  send.mockReset();
  expect(calls.every(name => name === "GetCommand")).toBe(true);
});

test.each([{ status: "approved" }, { status: "played" }, { status: "vetoed" },
  { shoutoutApproved: true }, { shoutoutApproved: false }])(
  "combined Venmo approval rejects additional changes %j", async body => {
    expect(await verify({ body })).toBe(400);
  },
);

test.each([99, 50001, 300.5, "300", null])("reject malformed or out-of-bounds cents %j", async cents => {
  expect(await verify({ body: { approveVenmoTipCents: cents } })).toBe(400);
  expect(send).not.toHaveBeenCalled();
});

test("invalid Bridge credentials stop before reading a guest's request", async () => {
  expect(await verify({ token: "not-the-token" })).toBe(403);
  expect(send).toHaveBeenCalledTimes(1);
});

test.each([{ eventId: "another-residency" }, { accountMode: "saas" },
  { event: { isActive: false } }, { event: { venmoHandle: " " } }])(
  "verification is exclusive to the legacy Gaslight event %j", async options => {
    expect(await verify(options)).toBe(403);
  },
);

test.each([
  { holidayNight: undefined }, { holidayNight: "2026-10-31" }, { tipAmount: 4 },
  { paymentFailureReason: "refunded" }, { status: "vetoed" }, { paymentStatus: "rejected" },
  { status: "approved" }, { status: "played" }, { paymentStatus: "verified" },
  { paidAt: "2027-01-01T01:15:00Z" }, { songTitle: "" },
  { stripePaymentAttemptId: "stripe-attempt" }, { paymentReference: "paypal-capture" },
])("decline an ineligible or changed quote %j", async request => {
  expect(await verify({ request })).toBe(409);
  expect(send).toHaveBeenCalledTimes(2);
});

test("the NYE quote cannot be verified after the Casper cutoff", async () => {
  jest.setSystemTime(new Date("2027-01-01T11:00:00Z"));
  expect(await verify()).toBe(403);
});

test("repeat approval is idempotent, including after a network retry", async () => {
  expect(await verify({ request: { status: "approved", paymentStatus: "verified", paidAt: "2027-01-01T01:15:00Z" } })).toBe(200);
  expect(send).toHaveBeenCalledTimes(2);
});
