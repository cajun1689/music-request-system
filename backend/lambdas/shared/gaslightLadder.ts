import {
  GetCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
  type UpdateCommandInput,
} from "@aws-sdk/lib-dynamodb";
import type { RequestRecord } from "./types";
import { docClient, env } from "./utils";

export const GASLIGHT_EVENT_ID = "gaslight-residency";
const STEP_CENTS = 100;
const holidays = new Map([
  ["03-17", "St. Patrick’s Day"],
  ["05-05", "Cinco de Mayo"],
  ["10-31", "Halloween"],
  ["12-31", "New Year’s Eve"],
]);
const casper = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
});

export function activeHoliday(
  event: { eventId: string; accountMode?: string },
  now = new Date(),
): { night: string; name: string } | undefined {
  if (event.eventId !== GASLIGHT_EVENT_ID
    || (event.accountMode !== undefined && event.accountMode !== "legacy")) return;

  const { year, month, day, hour } = Object.fromEntries(
    casper.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  const today = `${year}-${month}-${day}`;
  const current = holidays.get(today.slice(5));
  if (current) return { night: today, name: current };
  if (Number(hour) >= 4) return;

  // Use calendar arithmetic after converting to Casper time, including the January rollover.
  const prior = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) - 1));
  const night = prior.toISOString().slice(0, 10);
  const name = holidays.get(night.slice(5));
  return name ? { night, name } : undefined;
}

export class LadderConflict extends Error {}

function counter(night: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(night) || !holidays.has(night.slice(5))) {
    throw new LadderConflict("Invalid Gaslight holiday night.");
  }
  return {
    TableName: env.usageCountersTableName,
    Key: { scopeId: GASLIGHT_EVENT_ID, counterKey: `holiday#${night}` },
  };
}

function quote(request: RequestRecord) {
  const { eventId, requestId, holidayNight, tipAmount } = request;
  const cents = Math.round((tipAmount ?? 0) * 100);
  if (eventId !== GASLIGHT_EVENT_ID || !requestId || !holidayNight ||
    !Number.isSafeInteger(cents) || cents < STEP_CENTS || cents > 50000 || cents / 100 !== tipAmount) {
    throw new LadderConflict("Invalid holiday request or tip amount.");
  }
  return { cents, night: holidayNight, row: counter(holidayNight) };
}

export async function getMinimumCents(night: string): Promise<number> {
  const { Item } = await docClient.send(new GetCommand({ ...counter(night), ConsistentRead: true }));
  const highest = Item?.highestTipCents ?? 0;
  if (!Number.isSafeInteger(highest) || highest < 0 || highest > 50000) {
    throw new LadderConflict("Invalid holiday tip counter.");
  }
  return highest + STEP_CENTS;
}

// Retry write contention, never silently reinterpret a service failure as a price change.
async function transact(items: TransactWriteCommandInput["TransactItems"]): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      await docClient.send(new TransactWriteCommand({ TransactItems: items }));
      return true;
    } catch (error) {
      const failure = error as { name?: string; CancellationReasons?: { Code?: string }[] };
      const codes = failure.CancellationReasons?.map((reason) => reason.Code) ?? [];
      if (failure.name === "TransactionCanceledException"
        && (codes.length === 0 || codes.includes("ConditionalCheckFailed"))) return false;
      const busy = failure.name === "TransactionConflictException"
        || (failure.name === "TransactionCanceledException" && codes.includes("TransactionConflict"));
      if (!busy || attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, (10 + Math.random() * 20) * 2 ** attempt));
    }
  }
}

export async function putLadderRequest(request: RequestRecord): Promise<boolean> {
  const { cents, row, night } = quote(request);
  if (request.paymentStatus !== "pending_verification") {
    throw new LadderConflict("Holiday tips must be submitted for verification.");
  }
  // A pending quote reserves its own price only. It cannot raise anyone else's minimum.
  const saved = await transact([
    { ConditionCheck: {
      ...row,
      ConditionExpression: "attribute_not_exists(highestTipCents) OR highestTipCents <= :limit",
      ExpressionAttributeValues: { ":limit": cents - STEP_CENTS },
    } },
    { Put: {
      TableName: env.requestsTableName,
      Item: request,
      ConditionExpression: "attribute_not_exists(requestId)",
    } },
  ]);
  if (saved) return true;
  if (await getMinimumCents(night) > cents) return false;
  throw new LadderConflict("Holiday request could not be saved.");
}

export async function verifyLadderTip(
  request: RequestRecord,
  update: UpdateCommandInput,
): Promise<Record<string, unknown>> {
  const { cents, night, row } = quote(request);
  const { eventId, requestId, tipAmount } = request;
  const key = { eventId, requestId };
  if (update.TableName !== env.requestsTableName || update.Key?.eventId !== eventId
    || update.Key.requestId !== requestId || !update.UpdateExpression
    || update.ExpressionAttributeValues?.[":paymentStatus"] !== "verified"
    || (update.ExpressionAttributeValues[":tipAmount"] !== undefined
      && update.ExpressionAttributeValues[":tipAmount"] !== tipAmount)
    || (request.paymentStatus !== "pending_verification" && request.paymentStatus !== "verified")) {
    throw new LadderConflict("Invalid holiday tip verification.");
  }

  const readRequest = async () => {
    const { Item } = await docClient.send(new GetCommand({
      TableName: env.requestsTableName, Key: key, ConsistentRead: true,
    }));
    if (!Item || Item.holidayNight !== night || Item.tipAmount !== tipAmount) {
      throw new LadderConflict("The holiday request or its quoted amount has changed.");
    }
    return Item;
  };
  const payment = {
    TableName: env.requestsTableName,
    Key: key,
    UpdateExpression: update.UpdateExpression,
    ConditionExpression: [
      update.ConditionExpression && `(${update.ConditionExpression})`,
      "attribute_exists(eventId) AND attribute_exists(requestId)",
      "holidayNight = :ladderNight AND tipAmount = :ladderQuote AND paymentStatus = :ladderPending",
    ].filter(Boolean).join(" AND "),
    ExpressionAttributeNames: update.ExpressionAttributeNames,
    ExpressionAttributeValues: {
      ...update.ExpressionAttributeValues,
      ":ladderNight": night, ":ladderQuote": tipAmount, ":ladderPending": "pending_verification",
    },
  };

  if (request.paymentStatus === "pending_verification") {
    const raised = await transact([
      { Update: payment },
      { Update: {
        ...row,
        ConditionExpression: "attribute_not_exists(highestTipCents) OR highestTipCents < :cents",
        UpdateExpression: "SET highestTipCents = :cents, expiresAt = :expires",
        ExpressionAttributeValues: {
          ":cents": cents,
          // The dated key, not eventual TTL cleanup, controls the 4 a.m. reset.
          ":expires": Math.floor(Date.now() / 1000) + 7 * 86400,
        },
      } },
    ]);
    if (!raised) {
      const current = await readRequest();
      if (current.paymentStatus === "verified") return current;
      if (current.paymentStatus !== "pending_verification") {
        throw new LadderConflict("This holiday tip is no longer awaiting verification.");
      }
      // Another payment may have won while this guest was in checkout. Honor their
      // original quote without replacing the winning amount or extending its TTL.
      await transact([
        { Update: payment },
        { ConditionCheck: {
          ...row,
          ConditionExpression: "highestTipCents >= :cents",
          ExpressionAttributeValues: { ":cents": cents },
        } },
      ]);
    }
  }
  const saved = await readRequest();
  if (saved.paymentStatus !== "verified") {
    throw new LadderConflict("The holiday request changed during payment verification.");
  }
  return saved;
}
