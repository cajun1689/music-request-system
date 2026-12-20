import { handler as createRequest } from "../../backend/lambdas/api/createRequest";
import { handler as getEvent } from "../../backend/lambdas/api/getEvent";
import { classifyRequestGenre } from "../../backend/lambdas/shared/classifyRequestGenre";
import { GASLIGHT_EVENT_ID as eventId } from "../../backend/lambdas/shared/gaslightLadder";
import { docClient } from "../../backend/lambdas/shared/utils";

jest.mock("../../backend/lambdas/shared/utils", () => ({
  ...jest.requireActual("../../backend/lambdas/shared/utils"),
  docClient: { send: jest.fn() },
}));
jest.mock("../../backend/lambdas/shared/classifyRequestGenre", () => ({ classifyRequestGenre: jest.fn() }));
jest.mock("../../backend/lambdas/shared/moderateShoutout", () => ({
  moderateShoutout: async () => ({ severity: "ok", categories: [], flagged: false }),
}));

const send = docClient.send as jest.Mock;
const venue = { eventId, isActive: true, pushToken: "private", autoApproveList: ["Track"] };
const song = { songTitle: "Track", artistName: "Band" };
const paidCheckout = { ...song, paymentStatus: "pending_verification", tipAmount: 5.25 };
const night = "2026-12-31";
const closing = new Date("2027-01-01T11:00:00Z");

async function invoke(handler: typeof createRequest, body?: object) {
  const response = await handler({
    pathParameters: { eventId }, body: JSON.stringify(body),
  } as never, {} as never, jest.fn()) as { statusCode: number; body: string };
  return { status: response.statusCode, data: JSON.parse(response.body) };
}

function queueEmpty(extra = {}) {
  send.mockResolvedValueOnce({ Items: [] }).mockResolvedValueOnce({ Items: [] })
    .mockResolvedValueOnce({ Item: { ...venue, ...extra } });
}

beforeEach(() => {
  send.mockReset();
  jest.useFakeTimers().setSystemTime(new Date("2027-01-01T08:00:00Z"));
});
afterEach(() => { jest.useRealTimers(); });

test("guests see the holiday minimum without private event fields", async () => {
  send.mockResolvedValueOnce({ Item: venue }).mockResolvedValueOnce({ Item: { highestTipCents: 425 } });
  const { data } = await invoke(getEvent);
  expect(data.tipLadder).toEqual({ night, name: "New Year’s Eve", minimumCents: 525 });
  expect(data.pushToken).toBeUndefined();
  expect(data.autoApproveList).toBeUndefined();
  expect(send.mock.calls[1][0].input).toMatchObject({ ConsistentRead: true });
});

test.each([
  {}, { tipAmount: 5 }, { paymentStatus: "verified", tipAmount: 10 },
  { paymentStatus: "pending_verification", tipAmount: 0.99 },
  { paymentStatus: "pending_verification", tipAmount: 1.001 },
])("the server blocks holiday songs without a valid checkout %j", async (payload) => {
  queueEmpty();
  expect((await invoke(createRequest, { ...song, ...payload })).status).toBe(400);
  expect(send).toHaveBeenCalledTimes(3);
});

test("an auto-approve song is held at its server-accepted price without raising the ladder", async () => {
  queueEmpty();
  send.mockResolvedValueOnce({});
  const { status, data } = await invoke(createRequest, { ...paidCheckout, holidayNight: "2025-10-31" });
  expect(status).toBe(201);
  expect(data).toMatchObject({ holidayNight: night, paymentStatus: "pending_verification", status: "pending", tipAmount: 5.25 });
  expect(send.mock.calls[3][0].input.TransactItems).toMatchObject([
    { ConditionCheck: { ExpressionAttributeValues: { ":limit": 425 } } },
    { Put: { Item: data } },
  ]);
});

test.each([[525, "$6.25"], [50000, "closed"]])("a stale price fails before checkout at %i cents", async (highestTipCents, message) => {
  queueEmpty();
  send.mockRejectedValueOnce({ name: "TransactionCanceledException", CancellationReasons: [{ Code: "ConditionalCheckFailed" }] })
    .mockResolvedValue({ Item: { highestTipCents } });
  const { status, data } = await invoke(createRequest, paidCheckout);
  expect(status).toBe(409);
  expect(data.error).toContain(message);
  expect(data.requestId).toBeUndefined();
});

test("a blocked song cannot start a tip checkout", async () => {
  queueEmpty({ blockList: ["Track"] });
  expect((await invoke(createRequest, paidCheckout)).status).toBe(422);
  expect(send).toHaveBeenCalledTimes(3);
});

test("shoutouts are separate from holiday songs", async () => {
  send.mockResolvedValueOnce({ Item: venue }).mockResolvedValueOnce({});
  const { status, data } = await invoke(createRequest, { shoutout: "Happy new year!" });
  expect(status).toBe(201);
  expect(data.holidayNight).toBeUndefined();
});

test("when checkout crosses 4 a.m., ask the guest to review the new terms before payment", async () => {
  queueEmpty();
  (classifyRequestGenre as jest.Mock).mockImplementationOnce(() => { jest.setSystemTime(closing); });
  expect((await invoke(createRequest, paidCheckout)).status).toBe(409);
  expect(send).toHaveBeenCalledTimes(3);
});

test("the ordinary event and free auto-approval return at 4 a.m.", async () => {
  jest.setSystemTime(closing);
  send.mockResolvedValueOnce({ Item: venue });
  expect((await invoke(getEvent)).data.tipLadder).toBeUndefined();
  queueEmpty();
  send.mockResolvedValueOnce({});
  const { status, data } = await invoke(createRequest, song);
  expect(status).toBe(201);
  expect(data).toMatchObject({ status: "approved", paymentStatus: "unpaid" });
  expect(data.holidayNight).toBeUndefined();
});
