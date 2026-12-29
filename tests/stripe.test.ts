/** Stripe: checkout session shaping, the t=/v1= signature scheme, refunds. */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  InvalidSignatureError,
  PaymentError,
  PaymentRequest,
  PaymentStatus,
  RefundRequest,
  Signatures,
} from "../src/index.js";
import { RecordingTransport, formDict, makeClient } from "./helpers.js";

test("creates a checkout session", async () => {
  const transport = new RecordingTransport({
    "api.stripe.com": {
      id: "cs_test_a1",
      url: "https://checkout.stripe.com/c/pay/cs_test_a1",
      currency: "egp",
    },
  });
  const result = await makeClient(transport)
    .gateway("stripe")
    .createPayment(
      PaymentRequest.fromAmount(199.5, "ORDER-STRIPE", {
        description: "Stripe order",
        returnUrl: "https://example.com/return",
      }),
    );

  assert.equal(result.reference, "cs_test_a1");
  assert.ok((result.redirectUrl ?? "").startsWith("https://checkout.stripe.com/"));
  assert.equal(result.currency, "EGP");

  const request = transport.only();
  assert.equal(request.url, "https://api.stripe.com/v1/checkout/sessions");
  assert.equal(request.headers?.Authorization, "Bearer sk_test_stripe");

  const form = formDict(request);
  assert.equal(form.mode, "payment");
  assert.equal(form["line_items[0][price_data][unit_amount]"], "19950");
  assert.equal(form["line_items[0][price_data][currency]"], "egp");
  assert.equal(form.client_reference_id, "ORDER-STRIPE");
  assert.equal(form.success_url, "https://example.com/return?status=success");
  assert.equal(form.cancel_url, "https://example.com/return?status=canceled");
});

test("verifies the Stripe signature header", () => {
  const gateway = makeClient().gateway("stripe");

  const raw = JSON.stringify({
    type: "checkout.session.completed",
    data: {
      object: {
        client_reference_id: "ORDER-STRIPE",
        amount_total: 19950,
        currency: "egp",
        payment_intent: "pi_1",
      },
    },
  });
  const timestamp = "1700000000";
  const header = `t=${timestamp},v1=${Signatures.hmacSha256Hex(`${timestamp}.${raw}`, "whsec_test")}`;

  const event = gateway.parseWebhook(JSON.parse(raw), { "Stripe-Signature": header }, {}, raw);

  assert.equal(event.verified, true);
  assert.equal(event.status, PaymentStatus.PAID);
  assert.equal(event.amountMinor, 19950);
  assert.equal(event.transactionId, "pi_1");
  assert.equal(event.orderReference, "ORDER-STRIPE");
});

test("verifies a signature computed over the raw body bytes", () => {
  const gateway = makeClient().gateway("stripe");
  const raw = JSON.stringify({ type: "payment_intent.succeeded", data: { object: { amount: 500 } } });
  const header = `t=1700000000,v1=${Signatures.hmacSha256Hex(`1700000000.${raw}`, "whsec_test")}`;

  const event = gateway.parseWebhook(
    JSON.parse(raw),
    { "stripe-signature": header },
    {},
    new TextEncoder().encode(raw),
  );

  assert.equal(event.verified, true);
  assert.equal(event.amountMinor, 500);
});

test("rejects a bad Stripe signature", () => {
  const gateway = makeClient().gateway("stripe");
  const raw = JSON.stringify({ type: "checkout.session.completed", data: { object: {} } });

  assert.throws(
    () =>
      gateway.parseWebhook(
        JSON.parse(raw),
        { "stripe-signature": "t=1700000000,v1=deadbeef" },
        {},
        raw,
      ),
    InvalidSignatureError,
  );
});

test("rejects a header without a timestamp", () => {
  const gateway = makeClient().gateway("stripe");

  assert.throws(() => gateway.webhookSignature("{}", "v1=deadbeef"), PaymentError);
});

test("enforces a replay window only when configured", () => {
  const client = makeClient();
  client.config.gateways.stripe!.webhook_tolerance = 300;
  const gateway = (client.gateway("stripe"));

  const raw = JSON.stringify({ type: "checkout.session.completed", data: { object: {} } });
  const header = `t=1700000000,v1=${Signatures.hmacSha256Hex(`1700000000.${raw}`, "whsec_test")}`;

  assert.throws(
    () => gateway.parseWebhook(JSON.parse(raw), { "stripe-signature": header }, {}, raw),
    InvalidSignatureError,
  );
});

test("accepts a fresh event inside the replay window", () => {
  const client = makeClient();
  client.config.gateways.stripe!.webhook_tolerance = 300;
  const gateway = (client.gateway("stripe"));

  const raw = JSON.stringify({ type: "checkout.session.completed", data: { object: {} } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const header = `t=${timestamp},v1=${Signatures.hmacSha256Hex(`${timestamp}.${raw}`, "whsec_test")}`;

  assert.equal(
    gateway.parseWebhook(JSON.parse(raw), { "stripe-signature": header }, {}, raw).verified,
    true,
  );
});

test("refunds a payment intent", async () => {
  const transport = new RecordingTransport({
    "api.stripe.com": { id: "re_1", amount: 5000, status: "succeeded" },
  });
  const result = await makeClient(transport).gateway("stripe").refund(RefundRequest.partial("pi_1", 5000));

  assert.equal(result.status, PaymentStatus.PARTIALLY_REFUNDED);
  assert.equal(result.refundId, "re_1");

  const form = formDict(transport.only());
  assert.equal(form.payment_intent, "pi_1");
  assert.equal(form.amount, "5000");
});

test("maps a failed refund", async () => {
  const transport = new RecordingTransport({ "api.stripe.com": { id: "re_2", status: "failed" } });
  const result = await makeClient(transport).gateway("stripe").refund(RefundRequest.full("pi_1"));

  assert.equal(result.status, PaymentStatus.FAILED);
});

test("maps a paid checkout session on fetch", async () => {
  const transport = new RecordingTransport({
    "api.stripe.com": {
      id: "cs_test_a1",
      payment_status: "paid",
      client_reference_id: "ORDER-STRIPE",
      amount_total: 19950,
      currency: "egp",
      payment_intent: "pi_1",
    },
  });
  const result = await makeClient(transport).gateway("stripe").fetch("cs_test_a1");

  assert.equal(result.status, PaymentStatus.PAID);
  assert.equal(result.transactionId, "pi_1");
  assert.equal(result.orderReference, "ORDER-STRIPE");
});
