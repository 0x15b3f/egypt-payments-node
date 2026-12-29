/** Paymob: the documented HMAC string, a signed callback, and the request shaping. */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Customer,
  HttpResponse,
  InvalidSignatureError,
  PaymentError,
  PaymentMethod,
  PaymentRequest,
  PaymentStatus,
  RefundRequest,
  VoidRequest,
} from "../src/index.js";
import { RecordingTransport, bodyJson, makeClient } from "./helpers.js";

// The callback Paymob prints in its HMAC documentation.
const SAMPLE_CALLBACK = {
  type: "TRANSACTION",
  obj: {
    id: 192036465,
    pending: false,
    amount_cents: 100000,
    success: true,
    is_auth: false,
    is_capture: false,
    is_standalone_payment: true,
    is_voided: false,
    is_refunded: false,
    is_3d_secure: true,
    integration_id: 4097558,
    has_parent_transaction: false,
    created_at: "2024-06-13T11:33:44.592345",
    currency: "EGP",
    error_occured: false,
    owner: 302852,
    order: { id: 217503754, merchant_order_id: "ORDER-1" },
    source_data: { pan: "2346", sub_type: "MasterCard", type: "card" },
  },
};

const DOCUMENTED_HMAC_STRING =
  "1000002024-06-13T11:33:44.592345EGPfalsefalse1920364654097558" +
  "truefalsefalsefalsetruefalse217503754302852false2346MasterCardcardtrue";

function paymentRequest(): PaymentRequest {
  return PaymentRequest.fromAmount(100, "ORDER-9", {
    description: "Tera guide subscription",
    customer: Customer.make("Ismail Mohamed", "ismail@example.com", "01012345678"),
    returnUrl: "https://example.com/return",
    webhookUrl: "https://example.com/webhook/paymob",
  });
}

test("builds the exact string from Paymob's docs", () => {
  const client = makeClient();

  assert.equal((client.gateway("paymob")).hmacPayload(SAMPLE_CALLBACK), DOCUMENTED_HMAC_STRING);
});

test("accepts a callback signed with the hmac secret", () => {
  const gateway = makeClient().gateway("paymob");
  const hmac = gateway.webhookSignature(SAMPLE_CALLBACK);

  const event = gateway.parseWebhook(SAMPLE_CALLBACK, {}, { hmac });

  assert.equal(event.verified, true);
  assert.equal(event.status, PaymentStatus.PAID);
  assert.equal(event.orderReference, "ORDER-1");
  assert.equal(event.amountMinor, 100000);
  assert.equal(event.transactionId, "192036465");
});

test("accepts the hmac from a header or from the payload", () => {
  const gateway = makeClient().gateway("paymob");
  const hmac = gateway.webhookSignature(SAMPLE_CALLBACK);

  assert.equal(gateway.parseWebhook(SAMPLE_CALLBACK, { HMAC: hmac }).verified, true);
  assert.equal(gateway.parseWebhook({ ...SAMPLE_CALLBACK, hmac }, {}).verified, true);
});

test("rejects a callback signed with another secret", () => {
  const gateway = makeClient().gateway("paymob");

  assert.throws(
    () => gateway.parseWebhook(SAMPLE_CALLBACK, {}, { hmac: "a".repeat(128) }),
    InvalidSignatureError,
  );
});

test("creates an intention and returns the Unified Checkout url", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": { id: 555, client_secret: "cs_test_123" },
  });
  const result = await makeClient(transport).gateway("paymob").createPayment(paymentRequest());

  assert.equal(result.status, PaymentStatus.PENDING);
  assert.equal(result.reference, "555");
  assert.equal(
    result.redirectUrl,
    "https://eg.checkout.paymob.com/?publicKey=pk_test_paymob&clientSecret=cs_test_123",
  );

  const request = transport.only();
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://accept.paymob.com/v1/intention/");
  assert.equal(request.headers?.Authorization, "Token sk_test_paymob");

  const body = bodyJson(request);
  assert.equal(body.amount, 10000);
  assert.equal((body.billing_data as Record<string, unknown>).phone_number, "+201012345678");
  assert.deepEqual(body.payment_methods, [123456]);
  assert.equal(body.special_reference, "ORDER-9");
  assert.equal(body.notification_url, "https://example.com/webhook/paymob");
  assert.equal((body.items as Array<Record<string, unknown>>)[0]?.amount, 10000);
});

test("returns a sendable link for a payment request", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": { id: 556, client_secret: "cs_test_456" },
  });
  const result = await makeClient(transport).gateway("paymob").createPaymentRequest(paymentRequest());

  assert.match(result.redirectUrl ?? "", /clientSecret=cs_test_456/);
});

test("uses the wallet integration id when asked", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": { id: 1, client_secret: "cs" },
  });
  await makeClient(transport)
    .gateway("paymob")
    .createPayment(PaymentRequest.fromAmount(10, "ORD-W", { method: PaymentMethod.WALLET }));

  assert.deepEqual(bodyJson(transport.only()).payment_methods, [654321]);
});

test("falls back to the card integration id for a method without one", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": { id: 1, client_secret: "cs" },
  });
  await makeClient(transport)
    .gateway("paymob")
    .createPayment(PaymentRequest.fromAmount(10, "ORD-B", { method: PaymentMethod.BNPL }));

  assert.deepEqual(bodyJson(transport.only()).payment_methods, [123456]);
});

test("refunds a transaction", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": { id: 9, amount_cents: 5000 },
  });
  const result = await makeClient(transport).gateway("paymob").refund(RefundRequest.partial("777", 5000));

  assert.equal(result.status, PaymentStatus.PARTIALLY_REFUNDED);
  assert.equal(result.amountMinor, 5000);

  const request = transport.only();
  assert.equal(request.url, "https://accept.paymob.com/api/acceptance/void_refund/refund");
  assert.equal(bodyJson(request).amount_cents, "5000");
  assert.equal(bodyJson(request).transaction_id, "777");
});

test("voids a transaction", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": { id: 901, is_voided: true, success: true },
  });
  const result = await makeClient(transport).gateway("paymob").void(new VoidRequest({ transactionId: "777" }));

  assert.equal(result.status, PaymentStatus.CANCELED);
  assert.equal(result.isSuccessful(), true);
  assert.equal(result.transactionId, "777");

  const request = transport.only();
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://accept.paymob.com/api/acceptance/void_refund/void");
  assert.equal(request.headers?.Authorization, "Token sk_test_paymob");
  assert.deepEqual(bodyJson(request), { transaction_id: "777" });
});

test("maps a declined transaction", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": { id: 778, success: false, pending: false, amount_cents: 10000 },
  });
  const result = await makeClient(transport).gateway("paymob").fetch("778");

  assert.equal(result.status, PaymentStatus.FAILED);
  assert.equal(result.transactionId, "778");
});

test("maps a voided transaction", async () => {
  const transport = new RecordingTransport({ "accept.paymob.com": { id: 5, is_voided: true } });

  assert.equal((await makeClient(transport).gateway("paymob").fetch("5")).status, PaymentStatus.CANCELED);
});

test("maps a partially refunded transaction", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": { id: 6, is_refunded: true, refunded_amount_cents: 4000, amount_cents: 10000 },
  });

  assert.equal(
    (await makeClient(transport).gateway("paymob").fetch("6")).status,
    PaymentStatus.PARTIALLY_REFUNDED,
  );
});

test("refuses an intention without a client secret", async () => {
  const transport = new RecordingTransport({ "accept.paymob.com": { id: 1 } });

  await assert.rejects(
    () => makeClient(transport).gateway("paymob").createPayment(paymentRequest()),
    PaymentError,
  );
});

test("a non-2xx answer becomes a GatewayRequestError", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": () => new HttpResponse({ status: 422, body: '{"detail":"bad"}' }),
  });

  await assert.rejects(
    () => makeClient(transport).gateway("paymob").createPayment(paymentRequest()),
    (error: unknown) => {
      assert.ok(error instanceof PaymentError);
      assert.equal((error as { status?: number }).status, 422);
      return true;
    },
  );
});
