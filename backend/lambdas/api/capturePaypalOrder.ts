import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyHandlerV2 } from "aws-lambda";
import { GASLIGHT_EVENT_ID, LadderConflict, verifyLadderTip } from "../shared/gaslightLadder";
import type { EventRecord, RequestRecord } from "../shared/types";
import { docClient, env, json, parseBody } from "../shared/utils";

interface CapturePaypalOrderInput {
  orderId: string;
}

function paypalApiBase() {
  return env.paypalEnvironment === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";
}

async function getPaypalAccessToken() {
  if (!env.paypalClientId || !env.paypalClientSecret) {
    throw new Error("PayPal is not configured. Set PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET.");
  }
  const auth = Buffer.from(`${env.paypalClientId}:${env.paypalClientSecret}`).toString("base64");
  const response = await fetch(`${paypalApiBase()}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`PayPal auth failed: ${text || response.status}`);
  }
  const tokenData = (await response.json()) as { access_token: string };
  return tokenData.access_token;
}

interface PaypalAmount {
  value?: string;
  currency_code?: string;
}

// The return URL and the signed webhook can both report the same completed capture.
// Its original quote is binding even after the price rises or the holiday ends.
export async function verifyHolidayPaypalCapture(
  request: RequestRecord,
  captureId: string,
  amount: PaypalAmount | undefined,
  source: "paypal_automated" | "paypal_webhook",
) {
  if (amount?.currency_code !== "USD" || typeof amount.value !== "string"
    || !/^\d+(?:\.\d{1,2})?$/.test(amount.value)
    || Number(amount.value) <= 0 || Number(amount.value) !== request.tipAmount) {
    throw new LadderConflict("PayPal payment does not match the quoted USD tip.");
  }
  return verifyLadderTip(request, {
    TableName: env.requestsTableName,
    Key: { eventId: request.eventId, requestId: request.requestId },
    UpdateExpression:
      "SET paymentStatus = :paymentStatus, paymentReference = :paymentReference, paidAt = :paidAt, paymentVerifiedBy = :paymentVerifiedBy",
    ExpressionAttributeValues: {
      ":paymentStatus": "verified",
      ":paymentReference": captureId,
      ":paidAt": new Date().toISOString(),
      ":paymentVerifiedBy": source,
    },
  });
}

type PaypalCaptureResponse = {
  id?: string;
  status?: string;
  purchase_units?: Array<{
    custom_id?: string;
    payments?: {
      captures?: Array<{
        id?: string;
        status?: string;
        amount?: PaypalAmount;
      }>;
    };
  }>;
};

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const eventId = event.pathParameters?.eventId;
  const requestId = event.pathParameters?.requestId;
  if (!eventId || !requestId) {
    return json(400, { error: "eventId and requestId are required" });
  }

  const body = parseBody<CapturePaypalOrderInput>(event.body);
  const orderId = body?.orderId ?? event.queryStringParameters?.token;
  if (!orderId) {
    return json(400, { error: "orderId is required" });
  }

  const [requestResult, eventResult] = await Promise.all([
    docClient.send(
      new GetCommand({
        TableName: env.requestsTableName,
        Key: { eventId, requestId },
        ConsistentRead: eventId === GASLIGHT_EVENT_ID,
      }),
    ),
    docClient.send(new GetCommand({ TableName: env.eventsTableName, Key: { eventId } })),
  ]);
  const eventRecord = eventResult.Item as EventRecord | undefined;
  if (!eventRecord) return json(404, { error: "Event not found" });
  if (eventRecord.accountMode === "saas") {
    return json(409, { error: "This event uses Stripe for tips" });
  }
  const requestRecord = requestResult.Item as RequestRecord | undefined;
  if (!requestRecord) {
    return json(404, { error: "Request not found" });
  }
  if (requestRecord.paymentStatus === "verified") {
    return json(200, { verified: true, alreadyPaid: true, request: requestRecord });
  }
  const holiday = eventId === GASLIGHT_EVENT_ID && requestRecord.holidayNight;
  if (holiday && requestRecord.paymentStatus !== "pending_verification") {
    return json(409, { error: "This request is not awaiting payment." });
  }

  try {
    const accessToken = await getPaypalAccessToken();
    const captureResponse = await fetch(`${paypalApiBase()}/v2/checkout/orders/${orderId}/capture`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...(holiday ? { Prefer: "return=representation", "PayPal-Request-Id": `capture-${orderId}` } : {}),
      },
      body: "{}",
    });

    let payload: PaypalCaptureResponse;
    if (captureResponse.ok) {
      payload = (await captureResponse.json()) as PaypalCaptureResponse;
    } else {
      // If already captured, get order details and continue verification from there.
      const detailsResponse = await fetch(`${paypalApiBase()}/v2/checkout/orders/${orderId}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
      });
      if (!detailsResponse.ok) {
        const text = await captureResponse.text();
        return json(502, { error: text || "Unable to capture PayPal order" });
      }
      payload = (await detailsResponse.json()) as PaypalCaptureResponse;
    }

    const firstUnit = payload.purchase_units?.[0];
    const customId = firstUnit?.custom_id ?? "";
    if (customId !== `${eventId}:${requestId}`) {
      return json(400, { error: "PayPal order does not match this request" });
    }

    const capture = firstUnit?.payments?.captures?.find((item) => item.status === "COMPLETED");
    if (!capture?.id) {
      return json(400, { error: "PayPal payment not completed yet" });
    }
    if (holiday) {
      const request = await verifyHolidayPaypalCapture(requestRecord, capture.id, capture.amount, "paypal_automated");
      return json(200, { verified: true, orderId, captureId: capture.id, request });
    }

    const expectedAmount = typeof requestRecord.tipAmount === "number" ? requestRecord.tipAmount : 0;
    const paidAmount = Number(capture.amount?.value ?? "0");
    if (expectedAmount > 0 && paidAmount < expectedAmount) {
      return json(400, { error: "Captured amount is less than requested tip amount" });
    }

    const now = new Date().toISOString();
    const updated = await docClient.send(
      new UpdateCommand({
        TableName: env.requestsTableName,
        Key: { eventId, requestId },
        ConditionExpression: "attribute_exists(eventId) and attribute_exists(requestId)",
        UpdateExpression:
          "SET paymentStatus = :paymentStatus, paymentReference = :paymentReference, paidAt = :paidAt, paymentVerifiedBy = :paymentVerifiedBy",
        ExpressionAttributeValues: {
          ":paymentStatus": "verified",
          ":paymentReference": capture.id,
          ":paidAt": now,
          ":paymentVerifiedBy": "paypal_automated",
        },
        ReturnValues: "ALL_NEW",
      }),
    );

    return json(200, {
      verified: true,
      orderId,
      captureId: capture.id,
      request: updated.Attributes,
    });
  } catch (error) {
    if (error instanceof LadderConflict) return json(409, { error: error.message });
    return json(500, {
      error: `Failed to capture PayPal order: ${(error as Error).message}`,
    });
  }
};
