import type { APIGatewayProxyEventV2, APIGatewayProxyHandlerV2, Context } from "aws-lambda";
import { handler as order } from "../../backend/lambdas/api/createPaypalOrder";
import { handler as capture } from "../../backend/lambdas/api/capturePaypalOrder";
import { handler as webhook } from "../../backend/lambdas/api/paypalWebhook";
import { GASLIGHT_EVENT_ID } from "../../backend/lambdas/shared/gaslightLadder";
import { docClient, env } from "../../backend/lambdas/shared/utils";

const request = {
  eventId: GASLIGHT_EVENT_ID, requestId: "song", songTitle: "Test", artistName: "Artist",
  holidayNight: "2026-12-31", status: "pending", paymentStatus: "pending_verification", tipAmount: 5.25,
};
const venue = { eventId: request.eventId, accountMode: "legacy", isActive: true };
const amount = { value: "5.25", currency_code: "USD" };
const headers = {
  origin: "https://casperrequests.com", "paypal-transmission-id": "id", "paypal-transmission-time": "time",
  "paypal-cert-url": "url", "paypal-auth-algo": "algo", "paypal-transmission-sig": "sig",
};
const originalEnv = { ...env };
const originalFetch = global.fetch;
const api = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
const response = (body: object) => ({ ok: true, json: async () => body }) as Response;

async function call(handler: APIGatewayProxyHandlerV2, body: object, eventId = venue.eventId) {
  const result = await handler({
    pathParameters: { eventId, requestId: request.requestId }, headers, body: JSON.stringify(body),
  } as unknown as APIGatewayProxyEventV2, {} as Context, () => {});
  if (!result || typeof result === "string") throw Error("Missing payment response");
  return { code: result.statusCode, data: JSON.parse(result.body ?? "{}") };
}

function setupPayment(handler: typeof capture, money = amount, changes: Partial<typeof request> = {}) {
  const unit = {
    custom_id: `${request.eventId}:${request.requestId}`,
    payments: { captures: [{ id: "charge", status: "COMPLETED", amount: money }] },
  };
  const send = jest.spyOn(docClient, "send").mockResolvedValueOnce({ Item: { ...request, ...changes } } as never);
  api.mockResolvedValueOnce(response({ access_token: "token" }));
  if (handler === capture) send.mockResolvedValueOnce({ Item: venue } as never);
  else api.mockResolvedValueOnce(response({ verification_status: "SUCCESS" }));
  api.mockResolvedValueOnce(response({ purchase_units: [unit] }));
  const body = handler === capture ? { orderId: "order" } : {
    event_type: "PAYMENT.CAPTURE.COMPLETED",
    resource: { id: "charge", amount: money, supplementary_data: { related_ids: { order_id: "order" } } },
  };
  return { send, body };
}

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date("2027-01-01T08:00:00Z")); // 1 a.m. in Casper
  Object.assign(env, {
    paypalClientId: "test", paypalClientSecret: "test", paypalWebhookId: "test",
    requestsTableName: "Requests", usageCountersTableName: "Counts",
  });
  global.fetch = api.mockReset().mockRejectedValue(new Error("Unexpected PayPal call"));
  jest.spyOn(docClient, "send").mockRejectedValue(new Error("Unexpected database operation") as never);
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
  jest.useRealTimers();
  Object.assign(env, originalEnv);
});

describe("Gaslight holiday PayPal orders", () => {
  test.each([
    [1, {}], [5.251, {}], [6, {}], [5.25, { status: "vetoed" }], [5.25, { status: "approved" }],
    [5.25, { paymentStatus: "unpaid" }], [5.25, { paymentStatus: "rejected" }],
    [5.25, { holidayNight: undefined }], [5.25, { holidayNight: "2026-10-31" }], [5.25, { songTitle: "" }],
  ])("rejects a mismatched or ineligible checkout %s %j before calling PayPal", async (tipAmount, changes) => {
    jest.spyOn(docClient, "send")
      .mockResolvedValueOnce({ Item: { ...request, ...changes } } as never)
      .mockResolvedValueOnce({ Item: venue } as never);
    expect((await call(order, { tipAmount })).code).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });

  test.each([GASLIGHT_EVENT_ID, "other-venue"])("starts a valid checkout for %s", async (eventId) => {
    const send = jest.spyOn(docClient, "send")
      .mockResolvedValueOnce({ Item: { ...request, eventId, holidayNight: eventId === GASLIGHT_EVENT_ID ? request.holidayNight : undefined } } as never)
      .mockResolvedValueOnce({ Item: { ...venue, eventId } } as never);
    api
      .mockResolvedValueOnce(response({ access_token: "token" }))
      .mockResolvedValueOnce(response({ id: "order", links: [{ rel: "approve", href: "/approve" }] }));
    expect((await call(order, { tipAmount: 5.25 }, eventId)).code).toBe(200);
    expect(JSON.parse(String(api.mock.calls[1][1]?.body)).purchase_units[0].amount).toEqual(amount);
    expect(send).toHaveBeenCalledTimes(2); // Don't reprice a valid guest quote or advance on order creation.
  });
});

describe.each([
  { endpoint: capture, source: "paypal_automated" },
  { endpoint: webhook, source: "paypal_webhook" },
])("$source verification", ({ endpoint, source }) => {
  test("honors a nonholiday checkout already in flight when a holiday starts", async () => {
    const { send, body } = setupPayment(endpoint, amount, { holidayNight: undefined });
    send.mockResolvedValueOnce({ Attributes: { ...request, holidayNight: undefined, paymentStatus: "verified" } } as never);
    const result = await call(endpoint, body);
    expect(result.code).toBe(200);
    expect(send.mock.calls.at(-1)?.[0].input).toMatchObject({
      TableName: "Requests", ExpressionAttributeValues: { ":paymentStatus": "verified" },
    });
  });

  test("a duplicate notification for a verified request never increments the ladder", async () => {
    const { send, body } = setupPayment(endpoint, amount, { paymentStatus: "verified" });
    const result = await call(endpoint, body);
    expect(result.code).toBe(200);
    expect(endpoint === capture ? result.data.alreadyPaid : result.data.alreadyVerified).toBe(true);
    expect(send).toHaveBeenCalledTimes(endpoint === capture ? 2 : 1);
    if (endpoint === capture) expect(api).not.toHaveBeenCalled();
  });

  test.each([
    { value: "1.00", currency_code: "USD" }, { value: "5.26", currency_code: "USD" },
    { value: "5.25", currency_code: "EUR" }, { value: "5.25", currency_code: "" },
    { value: "5.251", currency_code: "USD" }, { value: "NaN", currency_code: "USD" },
  ])("never advances on a mismatched capture %j", async (money) => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const { send, body } = setupPayment(endpoint, money);
    const result = await call(endpoint, body);
    if (endpoint === capture) expect(result.code).toBe(409);
    else expect(result.data.ignored).toBe(true);
    expect(send).toHaveBeenCalledTimes(endpoint === capture ? 2 : 1);
  });

  test("verifies a completed payment against its original night even after rollover", async () => {
    jest.setSystemTime(new Date("2027-01-01T11:15:00Z"));
    const { send, body } = setupPayment(endpoint);
    send.mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({ Item: { ...request, paymentStatus: "verified" } } as never);
    const result = await call(endpoint, body);
    expect(result.code).toBe(200);
    expect(endpoint === capture ? result.data.verified : result.data.processed).toBe(true);
    const transaction = send.mock.calls[endpoint === capture ? 2 : 1][0].input;
    expect(transaction).toMatchObject({ TransactItems: [
      { Update: {
        TableName: "Requests",
        ExpressionAttributeValues: {
          ":paymentStatus": "verified", ":paymentReference": "charge", ":paymentVerifiedBy": source,
          ":ladderQuote": 5.25, ":ladderPending": "pending_verification",
        },
      } },
      { Update: {
        TableName: "Counts", Key: { scopeId: GASLIGHT_EVENT_ID, counterKey: "holiday#2026-12-31" },
        ExpressionAttributeValues: { ":cents": 525 },
      } },
    ] });
  });
});
