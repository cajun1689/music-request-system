import type { GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { handler as checkout } from "../../backend/lambdas/api/createRequest";
import { handler as event } from "../../backend/lambdas/api/getEvent";
import { handler as bridge } from "../../backend/lambdas/api/reviewRequestByToken";
import { handler as review } from "../../backend/lambdas/api/updateRequest";
import { GASLIGHT_EVENT_ID as eventId } from "../../backend/lambdas/shared/gaslightLadder";
import type { RequestRecord } from "../../backend/lambdas/shared/types";
import { docClient } from "../../backend/lambdas/shared/utils";

jest.mock("../../backend/lambdas/shared/utils", () => ({
  ...jest.requireActual("../../backend/lambdas/shared/utils"),
  docClient: { send: jest.fn() },
}));
jest.mock("../../backend/lambdas/shared/tenancy", () => ({
  requireEventAccess: async () => ({ eventRecord: { accountMode: "legacy" } }),
}));
jest.mock("../../backend/lambdas/shared/bridgeAuth", () => ({
  authorizeBridgeRequest: async () => ({ mode: "legacy" }),
}));
jest.mock("../../backend/lambdas/shared/classifyRequestGenre", () => ({ classifyRequestGenre: jest.fn() }));
jest.mock("../../backend/lambdas/shared/moderateShoutout", () => ({ moderateShoutout: jest.fn() }));

const night = "2026-12-31";
const counter = { scopeId: eventId, counterKey: "holiday#" + night };

async function invoke(handler: typeof checkout, body?: object, requestId?: string) {
  const response = await handler({
    pathParameters: { eventId, requestId }, body: JSON.stringify(body),
  } as never, {} as never, jest.fn()) as { statusCode: number; body: string };
  return { status: response.statusCode, data: JSON.parse(response.body) };
}

afterEach(() => { jest.useRealTimers(); jest.resetAllMocks(); });

test("NYE: four $3 quotes preserve $1, verified tips move the floor to $4 then $5 until 4 a.m. Casper", async () => {
  jest.useFakeTimers().setSystemTime(new Date("2027-01-01T02:15:00Z"));
  const songs = new Map<string, RequestRecord>();
  const raises: number[] = [];
  const approvals: string[] = [];
  const conflict = { name: "TransactionCanceledException", CancellationReasons: [{ Code: "ConditionalCheckFailed" }] };

  // Keep one in-memory counter across the guest, Bridge and dashboard handlers. Only successful
  // conditional transactions can change it, never a mocked sequence of prices.
  (docClient.send as jest.Mock).mockImplementation(async (cmd: GetCommand | QueryCommand | TransactWriteCommand) => {
    const highest = raises.at(-1) ?? 0;
    if ("IndexName" in cmd.input) {
      const status = cmd.input.ExpressionAttributeValues![":status"];
      return { Items: [...songs.values()].filter(song => song.status === status) };
    }
    if ("Key" in cmd.input) {
      const key = cmd.input.Key!;
      if (key.requestId) return { Item: songs.get(String(key.requestId)) };
      if (key.eventId === eventId) {
        return { Item: { eventId, isActive: true, accountMode: "legacy", pushToken: "test", venmoHandle: "test" } };
      }
      expect(key).toEqual(counter);
      return highest ? { Item: { highestTipCents: highest } } : {};
    }
    if (!("TransactItems" in cmd.input)) throw new Error("Unexpected database operation");
    const [first, second] = cmd.input.TransactItems!;
    if (second.Put) {
      expect(first.ConditionCheck?.Key).toEqual(counter);
      const song = second.Put.Item as unknown as RequestRecord;
      if (highest > Number(first.ConditionCheck!.ExpressionAttributeValues![":limit"])
        || songs.has(song.requestId)) throw conflict;
      songs.set(song.requestId, song);
      return {};
    }
    const payment = first.Update!;
    const song = songs.get(String(payment.Key!.requestId))!;
    const values = payment.ExpressionAttributeValues!;
    expect(payment.ExpressionAttributeNames?.["#status"]).toBe("status");
    expect(payment.ConditionExpression).toContain("#status = :pendingSong");
    expect(payment.ConditionExpression).toContain("paymentStatus = :ladderPending");
    expect(payment.UpdateExpression).toContain("paymentStatus = :paymentStatus");
    const approves = payment.UpdateExpression?.includes("#status");
    if (approves) {
      expect(payment.UpdateExpression).toContain("#status = :approvedSong");
      expect(values[":approvedSong"]).toBe("approved");
      for (const key of ["paymentReference", "stripePaymentAttemptId", "paidAt", "paymentFailureReason"]) {
        expect(payment.ConditionExpression).toContain(`attribute_not_exists(${key})`);
        if (Object.hasOwn(song, key)) throw conflict;
      }
    }
    expect(values).toMatchObject({
      ":ladderNight": song.holidayNight, ":ladderQuote": song.tipAmount,
      ":pendingSong": "pending", ":ladderPending": "pending_verification", ":paymentStatus": "verified",
    });
    const operation = (second.Update ?? second.ConditionCheck)!;
    expect(operation.Key).toEqual(counter);
    const cents = Number(operation.ExpressionAttributeValues![":cents"]);
    if (song.status !== values[":pendingSong"] || song.paymentStatus !== values[":ladderPending"]
      || (second.Update ? highest >= cents : highest < cents)) {
      throw conflict;
    }
    if (second.Update) raises.push(cents);
    if (approves) approvals.push(song.requestId);
    songs.set(song.requestId, {
      ...song, paymentStatus: "verified", status: approves ? "approved" : song.status,
      paidAt: String(values[":paidAt"]),
    });
    return {};
  });

  async function minimum() { return (await invoke(event)).data.tipLadder?.minimumCents; }
  const submit = (songTitle: string, tipAmount: number) => invoke(checkout, {
    songTitle, artistName: "Artist", paymentStatus: "pending_verification", tipAmount,
  });
  async function verify(requestId: string) {
    expect(await invoke(review, { paymentStatus: "verified" }, requestId)).toMatchObject({
      status: 200, data: { requestId, paymentStatus: "verified", status: "pending" },
    });
  }
  async function approveInBridge(requestId: string) {
    expect(await invoke(bridge, { requestId, approveVenmoTipCents: 300 })).toMatchObject({
      status: 200, data: { requestId, tipAmount: 3, paymentStatus: "verified", status: "approved" },
    });
  }

  for (const title of ["North", "South", "East", "West"]) {
    expect(await submit(title, 3)).toMatchObject({
      status: 201, data: { holidayNight: night, tipAmount: 3, paymentStatus: "pending_verification" },
    });
  }
  const [one, two, three, four] = [...songs.keys()];
  expect(await minimum()).toBe(100);
  await approveInBridge(one);
  expect(await minimum()).toBe(400);
  await approveInBridge(one); // A repeated click never approves or counts the same payment twice.
  expect(approvals).toEqual([one]);
  expect(songs.get(two)).toMatchObject({ status: "pending", paymentStatus: "pending_verification" });
  await verify(two);
  expect(await minimum()).toBe(400);
  expect(await submit("Blue", 3)).toMatchObject({ status: 409, data: { error: expect.stringContaining("$4.00") } });
  expect(songs.size).toBe(4);

  jest.setSystemTime(new Date("2027-01-01T08:00:00Z"));
  const next = await submit("Gold", 4);
  expect(next.status).toBe(201);
  expect(await minimum()).toBe(400);
  await verify(next.data.requestId);
  expect(await minimum()).toBe(500);
  await approveInBridge(three); // The original price stays valid after another guest raises the minimum.
  await verify(four);
  expect(approvals).toEqual([one, three]);
  expect((await submit("Blue", 4)).status).toBe(409);
  expect(raises).toEqual([300, 400]);
  jest.setSystemTime(new Date("2027-01-01T10:59:59.999Z"));
  expect(await minimum()).toBe(500);
  jest.setSystemTime(new Date("2027-01-01T11:00:00Z"));
  expect((await invoke(event)).data.tipLadder).toBeUndefined();
});
