import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyHandlerV2 } from "aws-lambda";
import type { EventRecord, RequestRecord, RequestStatus } from "../shared/types";
import { docClient, env, json, parseBody } from "../shared/utils";
import { authorizeBridgeRequest } from "../shared/bridgeAuth";
import { PLAYBACK_PAYMENT_CONDITION } from "../shared/confirmedPlayback";
import { activeHoliday, GASLIGHT_EVENT_ID, LadderConflict, verifyLadderTip } from "../shared/gaslightLadder";

const ALLOWED_STATUSES: RequestStatus[] = ["approved", "vetoed", "played"];

interface ReviewInput {
  requestId: string;
  status?: RequestStatus;
  shoutoutApproved?: boolean;
  approveVenmoTipCents?: number;
}

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const eventId = event.pathParameters?.eventId;
  if (!eventId) return json(400, { error: "eventId is required" });

  const input = parseBody<ReviewInput>(event.body);
  if (typeof input?.requestId !== "string" || !input.requestId.trim()) {
    return json(400, { error: "requestId is required" });
  }

  const hasStatus = input.status && ALLOWED_STATUSES.includes(input.status);
  const hasShoutout = typeof input.shoutoutApproved === "boolean";

  const cents = input.approveVenmoTipCents;
  if (cents !== undefined && (!Number.isSafeInteger(cents) || cents < 100 || cents > 50000
    || Object.keys(input).some(k => k !== "requestId" && k !== "approveVenmoTipCents"))) {
    return json(400, { error: "Approve a Venmo request with only the request ID and exact amount in cents." });
  }
  if (!hasStatus && !hasShoutout && cents === undefined) {
    return json(400, { error: "status or shoutoutApproved is required" });
  }

  const eventResponse = await docClient.send(
    new GetCommand({ TableName: env.eventsTableName, Key: { eventId } }),
  );
  const eventRecord = eventResponse.Item as EventRecord | undefined;
  if (!eventRecord) return json(404, { error: "Event not found" });

  const auth = await authorizeBridgeRequest(event, eventRecord);
  if (!auth) {
    return json(403, { error: "Invalid Bridge credential" });
  }

  const now = new Date().toISOString();
  if (cents !== undefined) {
    const holiday = activeHoliday(eventRecord);
    if (eventId !== GASLIGHT_EVENT_ID || !eventRecord.isActive || !eventRecord.venmoHandle?.trim() || !holiday) {
      return json(403, { error: "Bridge verification is only available during Gaslight holiday requests." });
    }
    const key = { eventId, requestId: input.requestId };
    const { Item } = await docClient.send(new GetCommand({
      TableName: env.requestsTableName, Key: key, ConsistentRead: true,
    }));
    const request = Item as RequestRecord | undefined;
    const changed = () => json(409, { error: "Request or payment changed. Refresh and check Venmo again." });
    if (!request || request.holidayNight !== holiday.night
      || !request.songTitle?.trim() || request.tipAmount !== cents / 100
      || request.paymentReference || request.stripePaymentAttemptId || request.paymentFailureReason) {
      return changed();
    }
    if (request.paymentStatus === "verified" && request.status === "approved") return json(200, request);
    if (request.status !== "pending" || request.paymentStatus !== "pending_verification" || request.paidAt) return changed();
    try {
      // The operator checked the Venmo receipt. Confirm it and queue the song
      // in the same transaction as the price change. Never count a veto or a failed approval.
      const operator = auth.mode === "device" ? `dj-bridge:${auth.device?.deviceId}` : "dj-bridge:gaslight-venmo";
      const saved = await verifyLadderTip(request, {
        TableName: env.requestsTableName, Key: key,
        ConditionExpression: "#status = :pendingSong AND attribute_not_exists(paymentReference) AND attribute_not_exists(stripePaymentAttemptId) AND attribute_not_exists(paidAt) AND attribute_not_exists(paymentFailureReason)",
        UpdateExpression: "SET paymentStatus = :paymentStatus, paidAt = :paidAt, paymentVerifiedBy = :operator,"
          + " #status = :approvedSong, reviewedAt = :paidAt, reviewedBy = :operator",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":pendingSong": "pending", ":paymentStatus": "verified", ":paidAt": now,
          ":approvedSong": "approved", ":operator": operator,
        },
      });
      return saved.status === "approved" ? json(200, saved) : changed();
    } catch (error) {
      if (error instanceof LadderConflict) return changed();
      throw error;
    }
  }
  const exprParts: string[] = [];
  const exprNames: Record<string, string> = {};
  const exprValues: Record<string, unknown> = {};

  if (hasStatus) {
    exprNames["#status"] = "status";
    exprParts.push("#status = :status", "reviewedAt = :reviewedAt", "reviewedBy = :reviewedBy");
    exprValues[":status"] = input.status;
    exprValues[":reviewedAt"] = now;
    exprValues[":reviewedBy"] = "dj-bridge";
    if (input.status === "played") {
      exprParts.push("playedAt = :playedAt");
      exprValues[":playedAt"] = now;
    }
  }

  if (hasShoutout) {
    exprParts.push("shoutoutApproved = :shoutoutApproved");
    exprValues[":shoutoutApproved"] = input.shoutoutApproved;
    if (input.shoutoutApproved) {
      exprParts.push("shoutoutApprovedAt = :shoutoutApprovedAt");
      exprValues[":shoutoutApprovedAt"] = now;
    }
  }

  let condition = "attribute_exists(eventId) and attribute_exists(requestId)";
  if (input.status === "approved" || input.status === "played") {
    condition += " and " + PLAYBACK_PAYMENT_CONDITION;
    exprValues[":verifiedTip"] = "verified";
  }
  try {
    const result = await docClient.send(
      new UpdateCommand({
        TableName: env.requestsTableName,
        Key: { eventId, requestId: input.requestId },
        ConditionExpression: condition,
        UpdateExpression: `SET ${exprParts.join(", ")}`,
        ExpressionAttributeNames: Object.keys(exprNames).length ? exprNames : undefined,
        ExpressionAttributeValues: exprValues,
        ReturnValues: "ALL_NEW",
      }),
    );
    return json(200, result.Attributes);
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") {
      return json(409, { error: "Request unavailable or holiday tip not yet verified." });
    }
    throw error;
  }
};
