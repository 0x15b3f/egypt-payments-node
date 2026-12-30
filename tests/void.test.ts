/** Void: the request/result shape, the two drivers that implement it, and the four that don't. */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PaymentStatus,
  UnsupportedOperationError,
  VoidRequest,
  VoidResult,
} from "../src/index.js";
import { RecordingTransport, bodyJson, makeClient } from "./helpers.js";

test("a void request serialises with snake_case keys", () => {
  const withOrder = VoidRequest.for("TX-1", "ORD-1");
  const withoutOrder = VoidRequest.for("TX-1");

  assert.deepEqual(withOrder.toJSON(), { transaction_id: "TX-1", order_reference: "ORD-1" });
  assert.deepEqual(withoutOrder.toJSON(), { transaction_id: "TX-1", order_reference: null });
  assert.equal(withOrder.transactionId, "TX-1");
  assert.equal(withOrder.orderReference, "ORD-1");
});

test("a void result serialises like the other results", () => {
  const result = new VoidResult({ gateway: "paymob", status: PaymentStatus.CANCELED, transactionId: "TX-1" });

  assert.deepEqual(Object.keys(result.toJSON()).sort(), [
    "gateway",
    "message",
    "status",
    "transaction_id",
  ]);
  assert.equal(result.toJSON().status, "canceled");
  assert.equal(result.isSuccessful(), true);
  assert.equal(new VoidResult({ gateway: "x", status: "pending" }).isSuccessful(), true);
  assert.equal(new VoidResult({ gateway: "x", status: "failed" }).isSuccessful(), false);
});

test("Paymob reports a refused void as failed", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": { success: false, is_voided: false, data: { message: "already captured" } },
  });
  const result = await makeClient(transport).gateway("paymob").void(VoidRequest.for("777"));

  assert.equal(result.status, PaymentStatus.FAILED);
  assert.equal(result.isSuccessful(), false);
  assert.equal(result.message, "already captured");
});

test("Kashier reports a refused void as failed", async () => {
  const transport = new RecordingTransport({
    "test-fep.kashier.io": { status: "FAILURE", response: { status: "DECLINED" } },
  });
  const result = await makeClient(transport)
    .gateway("kashier")
    .void(VoidRequest.for("TX-9", "ORD-9"));

  assert.equal(result.status, PaymentStatus.FAILED);
  assert.equal(result.message, "FAILURE");
});

test("Kashier falls back to the transaction id when there is no order reference", async () => {
  const transport = new RecordingTransport({ "test-fep.kashier.io": { status: "SUCCESS" } });

  await makeClient(transport).gateway("kashier").void(VoidRequest.for("TX-9"));

  assert.equal(transport.only().url, "https://test-fep.kashier.io/v3/orders/TX-9");
  assert.deepEqual(bodyJson(transport.only()), { apiOperation: "VOID" });
});

test("the drivers without void reject it instead of pretending", async () => {
  const client = makeClient();

  for (const name of ["fawry", "geidea", "stripe", "fake"] as const) {
    assert.equal(client.gateway(name).capabilities().void, false, `${name} advertises void`);
    await assert.rejects(
      () => client.gateway(name).void(VoidRequest.for("TX-1")),
      UnsupportedOperationError,
      `${name} did not reject void`,
    );
  }
});

test("a gateway that supports void returns a VoidResult", async () => {
  const transport = new RecordingTransport({
    "accept.paymob.com": { id: 901, is_voided: true },
  });
  const result = await makeClient(transport).gateway("paymob").void(VoidRequest.for("777"));

  assert.ok(result instanceof VoidResult);
  assert.equal(result.gateway, "paymob");
});
