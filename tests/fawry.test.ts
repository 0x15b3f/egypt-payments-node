/** Fawry: charge init, the v2 callback signature, refund and status lookups. */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Customer,
  InvalidSignatureError,
  PaymentRequest,
  PaymentStatus,
  RefundRequest,
  Signatures,
} from "../src/index.js";
import { RecordingTransport, bodyJson, makeClient } from "./helpers.js";

test("creates a reference-number payment request", async () => {
  const transport = new RecordingTransport({
    "atfawry.fawrystaging.com": {
      referenceNumber: "931011122",
      statusDescription: "Operation done successfully",
    },
  });
  const result = await makeClient(transport)
    .gateway("fawry")
    .createPaymentRequest(
      PaymentRequest.fromAmount(250, "ORDER-77", {
        description: "Fawry order",
        customer: Customer.make("Ismail", "ismail@example.com", "01012345678"),
      }),
    );

  assert.equal(result.status, PaymentStatus.PENDING);
  assert.equal(result.reference, "931011122");
  assert.equal(result.extra.payment_method, "PAYATFAWRY");

  const request = transport.only();
  assert.equal(request.url, "https://atfawry.fawrystaging.com/fawrypay-api/api/payments/init");

  const body = bodyJson(request);
  assert.equal(body.merchantCode, "merchant_code_fawry");
  assert.equal(body.amount, 250);
  assert.equal(body.currencyCode, "EGP");
  assert.equal(body.paymentMethod, "PAYATFAWRY");
  assert.equal(body.customerMobile, "+201012345678");
  assert.equal((body.chargeItems as Array<Record<string, unknown>>)[0]?.price, 250);
  assert.ok(body.signature);
});

test("signs the charge with the documented comma join", async () => {
  const transport = new RecordingTransport({
    "atfawry.fawrystaging.com": { referenceNumber: "1" },
  });
  await makeClient(transport)
    .gateway("fawry")
    .createPayment(PaymentRequest.fromAmount(250, "ORDER-77"));

  const expected = Signatures.sha256Hex(
    "merchant_code_fawry,ORDER-77,PAYATFAWRY,250.00,secure_key_fawry",
  );
  assert.equal(bodyJson(transport.only()).signature, expected);
  assert.equal((makeClient().gateway("fawry")).capabilities().hostedCheckout, true);
});

test("verifies the v2 server callback signature", () => {
  const gateway = makeClient().gateway("fawry");

  const payload: Record<string, unknown> = {
    merchantRefNumber: "ORDER-77",
    orderAmount: 250.0,
    orderStatus: "PAID",
    paymentMethod: "PAYATFAWRY",
    paymentRefNumber: "88112233",
  };
  payload.messageSignature = gateway.webhookSignature(payload);

  const event = gateway.parseWebhook(payload);

  assert.equal(event.status, PaymentStatus.PAID);
  assert.equal(event.orderReference, "ORDER-77");
  assert.equal(event.amountMinor, 25000);
  assert.equal(event.transactionId, "88112233");
  assert.equal(event.verified, true);
});

test("rejects a callback with the wrong signature", () => {
  const gateway = makeClient().gateway("fawry");

  assert.throws(
    () =>
      gateway.parseWebhook({
        merchantRefNumber: "ORDER-77",
        orderAmount: 250.0,
        orderStatus: "PAID",
        messageSignature: "nope",
      }),
    InvalidSignatureError,
  );
});

test("maps an unpaid callback to pending", () => {
  const gateway = makeClient().gateway("fawry");
  const payload: Record<string, unknown> = {
    merchantRefNumber: "ORDER-78",
    orderAmount: 10,
    orderStatus: "UNPAID",
    paymentMethod: "PAYATFAWRY",
    paymentRefNumber: "",
  };
  payload.messageSignature = gateway.webhookSignature(payload);

  assert.equal(gateway.parseWebhook(payload).status, PaymentStatus.PENDING);
});

test("refunds and reports the Fawry reference", async () => {
  const transport = new RecordingTransport({
    "atfawry.fawrystaging.com": {
      statusCode: 200,
      fawryRefNumber: "931011122",
      statusDescription: "Refunded",
    },
  });
  const result = await makeClient(transport)
    .gateway("fawry")
    .refund(RefundRequest.full("931011122", "Customer changed their mind"));

  assert.equal(result.status, PaymentStatus.REFUNDED);
  assert.equal(result.refundId, "931011122");

  const request = transport.only();
  assert.equal(request.url, "https://atfawry.fawrystaging.com/ECommerceWeb/Fawry/payments/refund");
  const body = bodyJson(request);
  assert.equal(body.referenceNumber, "931011122");
  assert.equal(body.reason, "Customer changed their mind");
  assert.ok(body.signature);
});

test("reports a failed refund when Fawry answers with another status code", async () => {
  const transport = new RecordingTransport({
    "atfawry.fawrystaging.com": { statusCode: 400, statusDescription: "Refund rejected" },
  });
  const result = await makeClient(transport).gateway("fawry").refund(RefundRequest.full("931011122"));

  assert.equal(result.status, PaymentStatus.FAILED);
});

test("fetches status with a signed query", async () => {
  const transport = new RecordingTransport({
    "atfawry.fawrystaging.com": {
      paymentStatus: "PAID",
      merchantRefNumber: "ORDER-77",
      fawryRefNumber: "931011122",
      paymentRefrenceNumber: "88112233",
      paymentAmount: "250.00",
    },
  });
  const result = await makeClient(transport).gateway("fawry").fetch("ORDER-77");

  assert.equal(result.status, PaymentStatus.PAID);
  assert.equal(result.transactionId, "88112233");
  assert.equal(result.amountMinor, 25000);

  const request = transport.only();
  assert.equal(request.method, "GET");
  assert.equal(request.params?.merchantCode, "merchant_code_fawry");
  assert.equal(request.params?.merchantRefNumber, "ORDER-77");
  assert.ok(request.params?.signature);
});

test("switches to production when sandbox is off", async () => {
  const transport = new RecordingTransport({ "www.atfawry.com": { referenceNumber: "1" } });
  const client = makeClient(transport);
  client.config.gateways.fawry!.sandbox = false;

  await (client.gateway("fawry")).createPayment(PaymentRequest.fromAmount(10, "ORD-1"));

  assert.ok(transport.only().url.startsWith("https://www.atfawry.com/"));
});

test("refuses an answer with neither a reference nor a payment url", async () => {
  const transport = new RecordingTransport({ "atfawry.fawrystaging.com": { statusCode: 200 } });

  await assert.rejects(
    () => makeClient(transport).gateway("fawry").createPayment(PaymentRequest.fromAmount(10, "O")),
    /Fawry did not return a referenceNumber or paymentUrl/,
  );
});
