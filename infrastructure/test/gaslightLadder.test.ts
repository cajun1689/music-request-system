import {
  GASLIGHT_EVENT_ID, LadderConflict, activeHoliday, getMinimumCents, putLadderRequest, verifyLadderTip,
} from "../../backend/lambdas/shared/gaslightLadder";
import type { RequestRecord } from "../../backend/lambdas/shared/types";
import { docClient, env } from "../../backend/lambdas/shared/utils";

const event = { eventId: GASLIGHT_EVENT_ID };
const night = "2026-12-31";
const key = { eventId: GASLIGHT_EVENT_ID, requestId: "song1" };
const counterKey = { scopeId: GASLIGHT_EVENT_ID, counterKey: "holiday#2026-12-31" };
const pending: RequestRecord = {
  ...key, holidayNight: night, songTitle: "Song", artistName: "Artist", status: "pending",
  tipAmount: 8.03, paymentStatus: "pending_verification", submittedAt: "2027-01-01T08:00:00Z",
};
const verified = { ...pending, paymentStatus: "verified" as const };
const update = {
  TableName: env.requestsTableName, Key: key,
  ConditionExpression: "#status = :pending",
  UpdateExpression: "SET paymentStatus = :paymentStatus, #status = :approved",
  ExpressionAttributeNames: { "#status": "status" },
  ExpressionAttributeValues: { ":paymentStatus": "verified", ":pending": "pending", ":approved": "approved" },
  ReturnValues: "ALL_NEW" as const,
};
const canceled = (code: string) => ({
  name: "TransactionCanceledException", CancellationReasons: [{ Code: "None" }, { Code: code }],
});
const conditional = canceled("ConditionalCheckFailed");

afterEach(() => { jest.restoreAllMocks(); });

describe("Gaslight holiday nights", () => {
  test.each([
    ["2026-03-17", "2026-03-17T06:00:00Z", "2026-03-18T10:00:00Z"],
    ["2026-05-05", "2026-05-05T06:00:00Z", "2026-05-06T10:00:00Z"],
    ["2026-10-31", "2026-10-31T06:00:00Z", "2026-11-01T11:00:00Z"],
    ["2026-12-31", "2026-12-31T07:00:00Z", "2027-01-01T11:00:00Z"],
  ])("%s runs from Casper midnight until the next 4 a.m.", (date, start, end) => {
    expect(activeHoliday(event, new Date(Date.parse(start) - 1))).toBeUndefined();
    expect(activeHoliday(event, new Date(start))?.night).toBe(date);
    expect(activeHoliday({ ...event, accountMode: "legacy" }, new Date(Date.parse(end) - 1))?.night).toBe(date);
    expect(activeHoliday(event, new Date(end))).toBeUndefined();
  });

  test("excludes other venues, SaaS and non-holidays", () => {
    const date = new Date(pending.submittedAt);
    expect(activeHoliday({ eventId: "another" }, date)).toBeUndefined();
    expect(activeHoliday({ ...event, accountMode: "saas" }, date)).toBeUndefined();
    expect(activeHoliday(event, new Date("2026-12-25T19:00:00Z"))).toBeUndefined();
  });

  test("starts at $1, adds a full dollar in cents, and exposes the checkout ceiling", async () => {
    const send = jest.spyOn(docClient, "send")
      .mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({ Item: { highestTipCents: 803 } } as never)
      .mockResolvedValueOnce({ Item: { highestTipCents: 50000 } } as never);
    expect(await getMinimumCents(night)).toBe(100);
    expect(await getMinimumCents(night)).toBe(903);
    expect(await getMinimumCents(night)).toBe(50100);
    expect(send.mock.calls[0][0].input).toMatchObject({ Key: counterKey, ConsistentRead: true });
  });

  test("a submitted quote must clear the live floor but never increments it", async () => {
    const send = jest.spyOn(docClient, "send").mockResolvedValueOnce({} as never);
    expect(await putLadderRequest(pending)).toBe(true);
    expect(send.mock.calls[0][0].input).toMatchObject({ TransactItems: [
      { ConditionCheck: { Key: counterKey, ConditionExpression: expect.stringContaining("highestTipCents <= :limit"),
        ExpressionAttributeValues: { ":limit": 703 } } },
      { Put: { Item: pending, ConditionExpression: "attribute_not_exists(requestId)" } },
    ] });
  });

  test("stale quotes fail before payment and a transient write conflict is retried", async () => {
    const send = jest.spyOn(docClient, "send")
      .mockRejectedValueOnce(canceled("TransactionConflict"))
      .mockRejectedValueOnce(conditional)
      .mockResolvedValueOnce({ Item: { highestTipCents: 704 } } as never);
    expect(await putLadderRequest(pending)).toBe(false);
    expect(send).toHaveBeenCalledTimes(3);
  });

  test("verification and raising the maximum are a single conditional transaction", async () => {
    const saved = { ...verified, status: "approved" };
    const send = jest.spyOn(docClient, "send")
      .mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({ Item: saved } as never);
    expect(await verifyLadderTip(pending, update)).toEqual(saved);
    expect(send.mock.calls[0][0].input).toMatchObject({ TransactItems: [
      { Update: { Key: key, UpdateExpression: update.UpdateExpression,
        ConditionExpression: expect.stringContaining("(#status = :pending)"),
        ExpressionAttributeValues: { ":ladderNight": night, ":ladderQuote": 8.03,
          ":ladderPending": "pending_verification" } } },
      { Update: { Key: counterKey, ConditionExpression: expect.stringContaining("highestTipCents < :cents"),
        ExpressionAttributeValues: { ":cents": 803, ":expires": expect.any(Number) } } },
    ] });
    expect(send.mock.calls[1][0].input).toMatchObject({ Key: key, ConsistentRead: true });
  });

  test("an equal or higher payment won the race, so verify without rewriting its counter", async () => {
    const send = jest.spyOn(docClient, "send")
      .mockRejectedValueOnce(conditional)
      .mockResolvedValueOnce({ Item: pending } as never)
      .mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({ Item: verified } as never);
    expect(await verifyLadderTip(pending, update)).toEqual(verified);
    expect(send.mock.calls[2][0].input).toMatchObject({ TransactItems: [
      { Update: { Key: key } },
      { ConditionCheck: { Key: counterKey, ConditionExpression: "highestTipCents >= :cents",
        ExpressionAttributeValues: { ":cents": 803 } } },
    ] });
  });

  test("a duplicate callback returns the winning verification without overwriting it", async () => {
    const send = jest.spyOn(docClient, "send")
      .mockRejectedValueOnce(conditional)
      .mockResolvedValueOnce({ Item: verified } as never)
      .mockResolvedValueOnce({ Item: verified } as never);
    expect(await verifyLadderTip(pending, update)).toEqual(verified);
    expect(await verifyLadderTip(verified, update)).toEqual(verified);
    expect(send).toHaveBeenCalledTimes(3);
  });

  test("cannot verify a changed quote, wrong event or sub-cent price", async () => {
    const send = jest.spyOn(docClient, "send")
      .mockRejectedValueOnce(conditional)
      .mockResolvedValueOnce({ Item: { ...verified, tipAmount: 8 } } as never);
    await expect(verifyLadderTip(pending, update)).rejects.toThrow(LadderConflict);
    await expect(putLadderRequest({ ...pending, eventId: "another" })).rejects.toThrow(LadderConflict);
    await expect(putLadderRequest({ ...pending, tipAmount: 1.011 })).rejects.toThrow(LadderConflict);
    await expect(putLadderRequest({ ...pending, tipAmount: 500.01 })).rejects.toThrow(LadderConflict);
    await expect(verifyLadderTip(pending, {
      ...update, ExpressionAttributeValues: { ...update.ExpressionAttributeValues, ":tipAmount": 9 },
    })).rejects.toThrow(LadderConflict);
    expect(send).toHaveBeenCalledTimes(2);
  });

  test("a validation failure is not a stale price and cannot downgrade a verified payment", async () => {
    const failure = canceled("ValidationError");
    const send = jest.spyOn(docClient, "send").mockRejectedValueOnce(failure);
    await expect(putLadderRequest(pending)).rejects.toEqual(failure);
    await expect(verifyLadderTip(verified, {
      ...update, ExpressionAttributeValues: { ":paymentStatus": "rejected" },
    })).rejects.toThrow(LadderConflict);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
