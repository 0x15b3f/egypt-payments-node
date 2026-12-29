/** Kashier: the documented order hash, the sorted-key webhook signature, session shaping. */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  InvalidSignatureError,
  PaymentError,
  PaymentMethod,
  PaymentRequest,
  PaymentStatus,
  RefundRequest,
  VoidRequest,
} from "../src/index.js";
import { RecordingTransport, bodyJson, makeClient } from "./helpers.js";

// Vector printed in https://developers.kashier.io/docs/direct-api/hashing
const DOCUMENTED_ORDER_HASH = "606a8a1307d64caf4e2e9bb724738f115a8972c27eccb2a8acd9194c357e4bec";

test("matches the documented order hash", () => {
  const client = makeClient();
  client.config.gateways.kashier!.api_key = "11111";

  assert.equal(
    (client.gateway("kashier")).orderHash("mid-0-1", "99", "20", "EGP"),
    DOCUMENTED_ORDER_HASH,
  );
});

test("verifies the webhook signature over sorted keys", () => {
  const gateway = makeClient().gateway("kashier");

  const data: Record<string, unknown> = {
    merchantOrderId: "1642935044835",
    kashierOrderId: "ORDER_ID",
    transactionId: "TX-1",
    status: "SUCCESS",
    method: "card",
    amount: 11334,
    currency: "EGP",
    transactionResponseCode: "00",
    signatureKeys: [
      "amount",
      "currency",
      "kashierOrderId",
      "merchantOrderId",
      "method",
      "status",
      "transactionId",
      "transactionResponseCode",
    ],
  };
  data.signature = gateway.webhookSignature(data);

  const event = gateway.parseWebhook({ event: "pay", data });

  assert.equal(event.status, PaymentStatus.PAID);
  assert.equal(event.orderReference, "1642935044835");
  assert.equal(event.amountMinor, 1133400);
  assert.equal(event.verified, true);
});

test("rejects a tampered webhook", () => {
  const gateway = makeClient().gateway("kashier");

  assert.throws(
    () =>
      gateway.parseWebhook({
        event: "pay",
        data: {
          merchantOrderId: "1",
          status: "SUCCESS",
          amount: 100,
          signatureKeys: ["amount", "merchantOrderId", "status"],
          signature: "deadbeef",
        },
      }),
    InvalidSignatureError,
  );
});

test("refuses a payload without signature keys", () => {
  const gateway = makeClient().gateway("kashier");

  assert.throws(() => gateway.webhookSignature({ status: "SUCCESS" }), PaymentError);
});

test("maps a refund webhook", () => {
  const gateway = makeClient().gateway("kashier");
  const data: Record<string, unknown> = {
    merchantOrderId: "ORD-1",
    status: "SUCCESS",
    amount: 100,
    signatureKeys: ["amount", "merchantOrderId", "status"],
  };
  data.signature = gateway.webhookSignature(data);

  const event = gateway.parseWebhook({ event: "partial_refund", data });

  assert.equal(event.status, PaymentStatus.PARTIALLY_REFUNDED);
});

test("creates a payment session", async () => {
  const transport = new RecordingTransport({
    "test-api.kashier.io": {
      _id: "sess_1",
      sessionUrl: "https://payments.kashier.io/session/sess_1?mode=test",
    },
  });
  const result = await makeClient(transport)
    .gateway("kashier")
    .createPayment(
      PaymentRequest.fromAmount(100, "ORDER-1", {
        description: "Test order",
        returnUrl: "https://example.com/return",
      }),
    );

  assert.equal(result.status, PaymentStatus.PENDING);
  assert.equal(result.reference, "sess_1");
  assert.match(result.redirectUrl ?? "", /mode=test/);

  const request = transport.only();
  assert.equal(request.url, "https://test-api.kashier.io/v3/payment/sessions");
  assert.equal(request.headers?.Authorization, "kashier_secret_key");
  assert.equal(request.headers?.["api-key"], "kashier_api_key");

  const body = bodyJson(request);
  assert.equal(body.amount, "100.00");
  assert.equal(body.merchantId, "MID-123-123");
  assert.equal(body.order, "ORDER-1");
  assert.equal(body.allowedMethods, "card,wallet");
  assert.equal(body.enable3DS, true);
  assert.match(String(body.expireAt), /Z$/);
});

test("asks Kashier for InstaPay when the caller wants it", async () => {
  const transport = new RecordingTransport({
    "test-api.kashier.io": { _id: "sess_2", sessionUrl: "https://payments.kashier.io/s/2" },
  });
  await makeClient(transport)
    .gateway("kashier")
    .createPayment(
      PaymentRequest.fromAmount(50, "ORDER-2", { method: PaymentMethod.INSTAPAY }),
    );

  assert.equal(bodyJson(transport.only()).allowedMethods, "instapay");
});

test("asks Kashier for a wallet-only session", async () => {
  const transport = new RecordingTransport({
    "test-api.kashier.io": { _id: "sess_3", sessionUrl: "https://payments.kashier.io/s/3" },
  });
  await makeClient(transport)
    .gateway("kashier")
    .createPayment(PaymentRequest.fromAmount(50, "ORDER-3", { method: PaymentMethod.WALLET }));

  assert.equal(bodyJson(transport.only()).allowedMethods, "wallet");
});

test("refuses a session without a session url", async () => {
  const transport = new RecordingTransport({ "test-api.kashier.io": { _id: "sess_1" } });

  await assert.rejects(
    () => makeClient(transport).gateway("kashier").createPayment(PaymentRequest.fromAmount(1, "O")),
    PaymentError,
  );
});

test("refunds through the order endpoint", async () => {
  const transport = new RecordingTransport({
    "test-fep.kashier.io": { status: "REFUNDED", transactionId: "tr_1" },
  });
  const result = await makeClient(transport)
    .gateway("kashier")
    .refund(new RefundRequest({ transactionId: "TX-9", amountMinor: 2500, orderReference: "ORD-9" }));

  assert.equal(result.status, PaymentStatus.PARTIALLY_REFUNDED);
  assert.equal(result.refundId, "tr_1");

  const request = transport.only();
  assert.equal(request.method, "PUT");
  assert.equal(request.url, "https://test-fep.kashier.io/v3/orders/ORD-9");
  const body = bodyJson(request);
  assert.equal(body.apiOperation, "REFUND");
  assert.deepEqual(body.transaction, { amount: 25 });
});

test("voids through the order endpoint", async () => {
  const transport = new RecordingTransport({ "test-fep.kashier.io": { status: "SUCCESS" } });
  const result = await makeClient(transport)
    .gateway("kashier")
    .void(new VoidRequest({ transactionId: "TX-9", orderReference: "ORD-9" }));

  assert.equal(result.status, PaymentStatus.CANCELED);
  assert.equal(result.isSuccessful(), true);
  assert.equal(result.message, "SUCCESS");

  const request = transport.only();
  assert.equal(request.method, "PUT");
  assert.equal(request.url, "https://test-fep.kashier.io/v3/orders/ORD-9");
  assert.deepEqual(bodyJson(request), { apiOperation: "VOID" });
  assert.equal(request.headers?.Authorization, "kashier_secret_key");
});

test("fetches a session and maps paid", async () => {
  const transport = new RecordingTransport({
    "test-api.kashier.io": {
      _id: "sess_1",
      status: "PAID",
      paymentParams: { order: "ORD-1", amount: "100.00", currency: "EGP" },
    },
  });
  const result = await makeClient(transport).gateway("kashier").fetch("sess_1");

  assert.equal(result.status, PaymentStatus.PAID);
  assert.equal(result.orderReference, "ORD-1");
  assert.equal(result.amountMinor, 10000);
});

test("switches to the live hosts when sandbox is off", async () => {
  const transport = new RecordingTransport({
    "api.kashier.io": { _id: "s", sessionUrl: "https://payments.kashier.io/s" },
  });
  const client = makeClient(transport);
  client.config.gateways.kashier!.sandbox = false;

  await (client.gateway("kashier")).createPayment(PaymentRequest.fromAmount(1, "O"));

  assert.ok(transport.only().url.startsWith("https://api.kashier.io/"));
});
