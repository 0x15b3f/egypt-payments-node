/** Geidea: the documented signature formula, the session call, honest capabilities. */

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import {
  Customer,
  PaymentRequest,
  PaymentStatus,
  RefundRequest,
  UnsupportedOperationError,
} from "../src/index.js";
import { RecordingTransport, bodyJson, makeClient } from "./helpers.js";

test("signs the documented concatenation", () => {
  const gateway = makeClient().gateway("geidea");

  const expected = createHmac("sha256", "geidea_api_password")
    .update("geidea_public_key1850.00EGPorder-1232024-02-21T05:16:48.000Z")
    .digest("base64");

  assert.equal(
    gateway.signature("geidea_public_key", "1850", "EGP", "order-123", "2024-02-21T05:16:48.000Z"),
    expected,
  );
});

test("creates a session and returns the embedded checkout script", async () => {
  const transport = new RecordingTransport({
    "api.merchant.geidea.net": { session: { id: "sess_9" }, detailedResponseMessage: "OK" },
  });
  const result = await makeClient(transport)
    .gateway("geidea")
    .createPayment(
      PaymentRequest.fromAmount(1850, "order-123", {
        description: "Geidea order",
        customer: Customer.make("Ismail Mohamed", "ismail@example.com", "01012345678"),
        returnUrl: "https://example.com/return",
      }),
    );

  assert.equal(result.status, PaymentStatus.PENDING);
  assert.equal(result.reference, "sess_9");
  assert.equal(result.extra.session_id, "sess_9");
  assert.match(String(result.extra.checkout_script), /geideaCheckout\.min\.js$/);
  assert.equal(result.extra.redirect_url, null); // no hpp_url configured

  const request = transport.only();
  assert.equal(request.url, "https://api.merchant.geidea.net/payment-intent/api/v2/direct/session");
  assert.ok(request.headers?.Authorization.startsWith("Basic "));

  const body = bodyJson(request);
  assert.equal(body.amount, 1850);
  assert.equal(body.currency, "EGP");
  assert.equal(body.merchantReferenceId, "order-123");
  assert.equal(body.paymentOperation, "Pay");
  assert.match(String(body.timestamp), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.ok(body.signature);
});

test("uses the KSA host when configured", async () => {
  const transport = new RecordingTransport({ "api.ksamerchant.geidea.net": { session: { id: "s" } } });
  const client = makeClient(transport);
  client.config.gateways.geidea!.region = "ksa";

  await (client.gateway("geidea")).createPayment(PaymentRequest.fromAmount(10, "ORD-1"));

  assert.ok(transport.only().url.startsWith("https://api.ksamerchant.geidea.net/"));
});

test("uses the UAE host and checkout script when configured", async () => {
  const transport = new RecordingTransport({ "api.geidea.ae": { session: { id: "s" } } });
  const client = makeClient(transport);
  client.config.gateways.geidea!.region = "uae";

  const result = await (client.gateway("geidea")).createPayment(PaymentRequest.fromAmount(10, "ORD-1"));

  assert.ok(transport.only().url.startsWith("https://api.geidea.ae/"));
  assert.equal(result.extra.checkout_script, "https://payments.geidea.ae/hpp/geideaCheckout.min.js");
});

test("marks callbacks unverified because Geidea does not document a signature", () => {
  const event = makeClient()
    .gateway("geidea")
    .parseWebhook({
      responseCode: "000",
      merchantReferenceId: "order-1",
      amount: 1850,
      orderId: "o_1",
    });

  assert.equal(event.status, PaymentStatus.PAID);
  assert.equal(event.verified, false);
  assert.equal(event.amountMinor, 185000);
});

test("refuses operations Geidea does not publish", async () => {
  const gateway = makeClient().gateway("geidea");

  await assert.rejects(() => gateway.refund(RefundRequest.full("t_1")), UnsupportedOperationError);
  await assert.rejects(() => gateway.fetch("t_1"), UnsupportedOperationError);
  await assert.rejects(
    () => gateway.createPaymentRequest(PaymentRequest.fromAmount(10, "ORD-1")),
    UnsupportedOperationError,
  );
});

test("capabilities say what is missing", () => {
  const caps = (makeClient().gateway("geidea")).capabilities();

  assert.equal(caps.hostedCheckout, true);
  assert.equal(caps.paymentRequest, false);
  assert.equal(caps.refund, false);
  assert.equal(caps.status, false);
  assert.ok(caps.notes.length > 0);
});
