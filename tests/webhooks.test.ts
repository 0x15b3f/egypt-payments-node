/** Webhook handling: 200 / 401 / 422, event routing, and the Express adapter. */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FakeGateway,
  PaymentStatus,
  Signatures,
  UnsupportedOperationError,
  WebhookEvent,
  dispatch,
  expressWebhookHandler,
  handleWebhook,
} from "../src/index.js";
import type { WebhookReplyLike } from "../src/index.js";
import { makeClient } from "./helpers.js";

const RAW = '{"order_reference": "ORDER-1", "status": "paid", "amount_minor": 5000}';
const PAYLOAD = { order_reference: "ORDER-1", status: "paid", amount_minor: 5000 };

test("accepts a signed webhook and dispatches", async () => {
  const client = makeClient();
  const seen: WebhookEvent[] = [];
  const signature = Signatures.hmacSha256Hex(RAW, "fake-secret");

  const response = await handleWebhook(
    client,
    "fake",
    PAYLOAD,
    { "X-Fake-Signature": signature },
    {},
    RAW,
    { onSuccess: (event) => void seen.push(event) },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { status: "ok" });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.orderReference, "ORDER-1");
  assert.equal(seen[0]!.amountMinor, 5000);
});

test("rejects a webhook with a bad signature", async () => {
  const response = await handleWebhook(
    makeClient(),
    "fake",
    { order_reference: "1" },
    { "x-fake-signature": "nope" },
    {},
    RAW,
  );

  assert.equal(response.status, 401);
  assert.equal(response.body.status, "invalid_signature");
});

test("answers 422 when a gateway cannot verify webhooks", async () => {
  class BlindGateway extends FakeGateway {
    override readonly name: string = "blind";

    override parseWebhook(): WebhookEvent {
      throw UnsupportedOperationError.forGateway(this.name, "webhooks");
    }
  }

  const client = makeClient();
  client.register("blind", (config, transport) => new BlindGateway(config, transport));

  const response = await handleWebhook(client, "blind", {}, {}, {});

  assert.equal(response.status, 422);
  assert.equal(response.body.status, "unsupported");
});

test("dispatch routes by status", async () => {
  const paid = new WebhookEvent({ gateway: "fake", status: PaymentStatus.PAID });
  const pending = new WebhookEvent({ gateway: "fake", status: PaymentStatus.PENDING });
  const failed = new WebhookEvent({ gateway: "fake", status: PaymentStatus.FAILED });

  assert.equal(await dispatch(paid), "success");
  assert.equal(await dispatch(pending), "pending");
  assert.equal(await dispatch(failed), "failure");

  const calls: string[] = [];
  await dispatch(paid, { onSuccess: () => void calls.push("success") });
  await dispatch(pending, { onPending: () => void calls.push("pending") });
  await dispatch(failed, { onFailure: () => void calls.push("failure") });

  assert.deepEqual(calls, ["success", "pending", "failure"]);
});

test("an authorized event counts as success", async () => {
  const event = new WebhookEvent({ gateway: "paymob", status: PaymentStatus.AUTHORIZED });

  assert.equal(event.isSuccessful(), true);
  assert.equal(await dispatch(event), "success");
});

function makeReply(answers: Array<{ status: number; body: unknown }>): WebhookReplyLike {
  const reply = {
    status(code: number) {
      return {
        status: reply.status,
        json(body: unknown) {
          answers.push({ status: code, body });
          return body;
        },
      };
    },
    json(body: unknown) {
      answers.push({ status: 200, body });
      return body;
    },
  };
  return reply as WebhookReplyLike;
}

test("the Express adapter answers with the status and body", async () => {
  const client = makeClient();
  const handler = expressWebhookHandler(client, "fake");
  const answers: Array<{ status: number; body: unknown }> = [];
  const signature = Signatures.hmacSha256Hex(RAW, "fake-secret");

  await handler(
    { body: PAYLOAD, headers: { "x-fake-signature": signature }, query: {}, rawBody: RAW },
    makeReply(answers),
  );

  assert.equal(answers.length, 1);
  assert.equal(answers[0]!.status, 200);
  assert.deepEqual(answers[0]!.body, { status: "ok" });
});

test("the Express adapter answers 401 for a bad signature", async () => {
  const handler = expressWebhookHandler(makeClient(), "fake");
  const answers: Array<{ status: number; body: unknown }> = [];

  await handler(
    { body: PAYLOAD, headers: { "x-fake-signature": "nope" }, query: {}, rawBody: RAW },
    makeReply(answers),
  );

  assert.equal(answers[0]!.status, 401);
});

test("the Express adapter takes the handlers as the second argument", async () => {
  const seen: WebhookEvent[] = [];
  const handler = expressWebhookHandler(makeClient(), {
    onSuccess: (event) => void seen.push(event),
  });
  const answers: Array<{ status: number; body: unknown }> = [];
  const signature = Signatures.hmacSha256Hex(RAW, "fake-secret");

  await handler(
    {
      body: PAYLOAD,
      headers: { "x-fake-signature": signature },
      query: {},
      rawBody: RAW,
      url: "/egypt-payments/webhook/fake",
    },
    makeReply(answers),
  );

  assert.equal(answers[0]!.status, 200);
  assert.equal(seen.length, 1);
});

test("the Express adapter reads the gateway from the route when not given one", async () => {
  const handler = expressWebhookHandler(makeClient());
  const answers: Array<{ status: number; body: unknown }> = [];
  const signature = Signatures.hmacSha256Hex(RAW, "fake-secret");

  await handler(
    {
      body: PAYLOAD,
      headers: { "x-fake-signature": signature },
      query: {},
      rawBody: RAW,
      url: "/egypt-payments/webhook/fake",
    },
    makeReply(answers),
  );

  assert.deepEqual(
    answers.map((answer) => answer.status),
    [200],
  );
});

test("the Express adapter refuses to guess a gateway", async () => {
  const handler = expressWebhookHandler(makeClient());

  await assert.rejects(
    () => handler({ body: PAYLOAD, headers: {}, query: {}, url: "/nothing" }, makeReply([])),
    /could not tell which gateway/,
  );
});
