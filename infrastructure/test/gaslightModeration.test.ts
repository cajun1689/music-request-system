import { handler as dashboard } from "../../backend/lambdas/api/updateRequest";
import { handler as bridge } from "../../backend/lambdas/api/reviewRequestByToken";
import { handler as detect } from "../../backend/lambdas/api/detectPlayed";
import { canPlayRequest, buildRequestMatchUpdatePlan } from "../../backend/lambdas/shared/confirmedPlayback";
import { docClient } from "../../backend/lambdas/shared/utils";

jest.mock("../../backend/lambdas/shared/tenancy", () => ({
  requireEventAccess: async () => ({ eventRecord: { accountMode: "legacy" } }),
}));
jest.mock("../../backend/lambdas/shared/bridgeAuth", () => ({
  authorizeBridgeRequest: async () => true,
}));
jest.mock("../../backend/lambdas/shared/utils", () => ({
  ...jest.requireActual("../../backend/lambdas/shared/utils"),
  docClient: { send: jest.fn() },
}));

const send = docClient.send as jest.Mock;
const eventId = "gaslight-residency";
const requestId = "test-request";
const pending = {
  eventId, requestId, holidayNight: "2026-12-31", paymentStatus: "pending_verification",
  tipAmount: 5, status: "pending",
} as const;
const conflict = Object.assign(new Error(), { name: "ConditionalCheckFailedException" });

async function invoke(handler: typeof dashboard, body: object) {
  return await handler({
    pathParameters: { eventId, requestId },
    body: JSON.stringify({ requestId, ...body }),
  } as never, {} as never, jest.fn()) as { statusCode: number };
}

beforeEach(() => send.mockReset());

test("manual track detection skips unpaid holiday matches and checks again before marking played", async () => {
  const song = { ...pending, status: "approved", songTitle: "Track", artistName: "Band" };
  const track = { playedTitle: "Track", playedArtist: "Band" };
  send.mockResolvedValueOnce({ Items: [song] });
  expect((await invoke(detect, track)).statusCode).toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
  send.mockResolvedValueOnce({ Items: [{ ...song, paymentStatus: "verified" }] })
    .mockResolvedValueOnce({ Attributes: { status: "played" } });
  expect((await invoke(detect, track)).statusCode).toBe(200);
  const update = send.mock.calls[2][0].input;
  expect(update.ConditionExpression).toContain("paymentStatus = :verifiedTip");
  expect(update.ExpressionAttributeValues[":verifiedTip"]).toBe("verified");
});

test.each(["approved", "played"])("DJs and Bridge require verified holiday tips before marking %s", async (status) => {
  send.mockRejectedValueOnce(conflict);
  expect((await invoke(dashboard, { status })).statusCode).toBe(409);
  send.mockResolvedValueOnce({ Item: { eventId } }).mockRejectedValueOnce(conflict);
  expect((await invoke(bridge, { status })).statusCode).toBe(409);
  for (const index of [0, 2]) {
    const write = send.mock.calls[index][0].input;
    expect(write.ConditionExpression).toContain("(attribute_not_exists(holidayNight) OR paymentStatus = :verifiedTip)");
    expect(write.ExpressionAttributeValues[":verifiedTip"]).toBe("verified");
  }
});

test("verified holiday payments use the stored quote, even on combined manual approval", async () => {
  send.mockResolvedValueOnce({ Item: pending }).mockResolvedValueOnce({})
    .mockResolvedValueOnce({ Item: { ...pending, paymentStatus: "verified", status: "approved" } });
  expect((await invoke(dashboard, { paymentStatus: "verified", status: "approved" })).statusCode).toBe(200);
  const [song, counter] = send.mock.calls[1][0].input.TransactItems;
  expect(song.Update.ConditionExpression).toContain("#status = :pendingSong");
  expect(song.Update.ExpressionAttributeValues).toMatchObject({
    ":status": "approved", ":paymentStatus": "verified", ":ladderQuote": 5,
    ":pendingSong": "pending", ":ladderPending": "pending_verification",
  });
  expect(counter.Update.ExpressionAttributeValues[":cents"]).toBe(500);
});

test("rejecting a payment vetoes the request only if still pending", async () => {
  send.mockResolvedValueOnce({ Item: pending }).mockRejectedValueOnce(conflict);
  expect((await invoke(dashboard, { paymentStatus: "rejected" })).statusCode).toBe(409);
  const write = send.mock.calls[1][0].input;
  expect(write.ConditionExpression).toContain("paymentStatus = :pendingTip");
  expect(write.ExpressionAttributeValues).toMatchObject({
    ":status": "vetoed", ":paymentStatus": "rejected", ":pendingTip": "pending_verification",
  });
});

test.each([{ tipAmount: 10 }, { paymentStatus: "unpaid" }, { paymentStatus: "pending_verification" }])(
  "verified amounts cannot be changed or reset with %j", async (body) => {
    send.mockResolvedValueOnce({ Item: { ...pending, paymentStatus: "verified" } });
    expect((await invoke(dashboard, body)).statusCode).toBe(409);
    expect(send).toHaveBeenCalledTimes(1);
  },
);

test("ordinary Gaslight payments skip the holiday counter", async () => {
  send.mockResolvedValueOnce({ Item: { ...pending, holidayNight: undefined } })
    .mockResolvedValueOnce({ Attributes: { paymentStatus: "verified" } });
  expect((await invoke(dashboard, { paymentStatus: "verified" })).statusCode).toBe(200);
  expect(send.mock.calls[1][0].input.UpdateExpression).toContain("paymentStatus = :paymentStatus");
});

test("auto-match ignores unpaid holiday songs, including at the final write", () => {
  expect(canPlayRequest(pending)).toBe(false);
  expect(canPlayRequest({ ...pending, paymentStatus: "rejected" })).toBe(false);
  expect(canPlayRequest({ ...pending, paymentStatus: "verified" })).toBe(true);
  expect(canPlayRequest({ paymentStatus: "unpaid" })).toBe(true);
  for (const playbackConfirmed of [true, false]) {
    const plan = buildRequestMatchUpdatePlan({
      playbackConfirmed, matchedWasPending: true, now: "2027-01-01T06:30:00.000Z", reviewedBy: "DJ",
    });
    expect(plan.conditionExpression).toContain("(attribute_not_exists(holidayNight) OR paymentStatus = :verifiedTip)");
    expect(plan.expressionAttributeValues[":verifiedTip"]).toBe("verified");
  }
});
