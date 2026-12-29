/** The client: driver resolution, the fake end-to-end flow, config handling. */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Customer,
  EgyptPayments,
  FakeGateway,
  FawryGateway,
  GeideaGateway,
  KashierGateway,
  PaymentError,
  PaymentMethod,
  PaymentRequest,
  VoidRequest,
  PaymentStatus,
  PaymobGateway,
  RefundRequest,
  Signatures,
  StripeGateway,
  UnsupportedOperationError,
  createEgyptPayments,
  handleWebhook,
} from "../src/index.js";
import { RecordingTransport, TEST_CONFIG, makeClient } from "./helpers.js";

test("resolves every bundled driver", () => {
  const client = makeClient();

  assert.ok(client.gateway("paymob") instanceof PaymobGateway);
  assert.ok(client.gateway("kashier") instanceof KashierGateway);
  assert.ok(client.gateway("fawry") instanceof FawryGateway);
  assert.ok(client.gateway("geidea") instanceof GeideaGateway);
  assert.ok(client.gateway("stripe") instanceof StripeGateway);
  assert.ok(client.gateway("fake") instanceof FakeGateway);
  assert.equal(client.defaultGateway, "paymob");
});

test("available lists the configured gateways", () => {
  assert.deepEqual(makeClient().available().sort(), [
    "fake",
    "fawry",
    "geidea",
    "kashier",
    "paymob",
    "stripe",
  ]);
});

test("an unknown gateway throws a PaymentError naming the alternatives", () => {
  assert.throws(
    () => makeClient().gateway("nope"),
    (error: unknown) =>
      error instanceof PaymentError && /Unknown payment gateway 'nope'/.test(error.message),
  );
});

test("capabilities report honestly", () => {
  const table = makeClient().capabilities();

  assert.equal(table.paymob?.refund, true);
  assert.equal(table.geidea?.refund, false);
  assert.equal(table.geidea?.payment_request, false);
  assert.ok((table.stripe?.methods as string[]).includes("card"));
});

test("void is advertised only where it works", async () => {
  const client = makeClient();

  assert.equal(client.gateway("paymob").capabilities().void, true);
  assert.equal(client.gateway("kashier").capabilities().void, true);
  assert.equal(client.gateway("fawry").capabilities().void, false);
  assert.equal(client.gateway("stripe").capabilities().void, false);

  await assert.rejects(
    () => client.gateway("fawry").void(new VoidRequest({ transactionId: "t_1" })),
    UnsupportedOperationError,
  );
});

test("reads configuration from the environment", () => {
  const client = new EgyptPayments(undefined, {
    transport: new RecordingTransport(),
    env: {
      EGYPT_PAYMENTS_GATEWAY: "fake",
      PAYMOB_SECRET_KEY: "sk_from_env",
      PAYMOB_INTEGRATION_ID_CARD: "999",
      EGYPT_PAYMENTS_TIMEOUT: "12",
    },
  });

  assert.equal(client.defaultGateway, "fake");
  assert.equal(client.gatewayConfig("paymob").secret_key, "sk_from_env");
  assert.equal(
    (client.gatewayConfig("paymob").integration_ids as Record<string, unknown>).card,
    999,
  );
  assert.equal(client.gatewayConfig("paymob").http_timeout, 12);
});

test("explicit config wins over the environment", () => {
  const client = new EgyptPayments(
    { gateways: { paymob: { secret_key: "sk_explicit" } } },
    { transport: new RecordingTransport(), env: { PAYMOB_SECRET_KEY: "sk_from_env" } },
  );

  assert.equal(client.gatewayConfig("paymob").secret_key, "sk_explicit");
});

test("accepts the shorthand config the spec shows for Node", () => {
  const client = createEgyptPayments(
    { default: "kashier", kashier: { merchant_id: "MID-1", api_key: "a", secret_key: "s" } },
    { transport: new RecordingTransport(), env: {} },
  );

  assert.equal(client.defaultGateway, "kashier");
  assert.equal(client.gatewayConfig("kashier").merchant_id, "MID-1");
  // The bundled defaults for every other driver are still there.
  assert.equal(client.gatewayConfig("paymob").base_url, "https://accept.paymob.com");
});

test("a missing credential names the key", async () => {
  const client = new EgyptPayments(
    {
      ...TEST_CONFIG,
      gateways: {
        ...TEST_CONFIG.gateways,
        paymob: { public_key: "pk", integration_ids: { card: 1 } },
      },
    },
    { transport: new RecordingTransport(), env: {} },
  );

  await assert.rejects(
    () => client.gateway("paymob").createPayment(PaymentRequest.fromAmount(10, "ORD-1")),
    /paymob\.secret_key/,
  );
});

test("the fake driver runs the whole flow", async () => {
  const gateway = makeClient().gateway("fake");

  const payment = await gateway.createPayment(
    PaymentRequest.fromAmount(50, "ORD-1", { method: PaymentMethod.CARD }),
  );
  assert.equal(payment.status, PaymentStatus.PENDING);
  assert.equal(payment.reference, "fake_ORD-1");
  assert.equal(payment.redirectUrl, "https://fake.test/checkout/ORD-1");
  assert.equal(payment.amountMinor, 5000);

  const request = await gateway.createPaymentRequest(PaymentRequest.fromAmount(50, "ORD-2"));
  assert.equal(request.reference, "fake_ORD-2");

  const refund = await gateway.refund(RefundRequest.partial("fake_txn_1", 2500));
  assert.equal(refund.status, PaymentStatus.PARTIALLY_REFUNDED);
  assert.equal(refund.refundId, "fake_refund_fake_txn_1");

  const fetched = await gateway.fetch("ORD-1");
  assert.equal(fetched.status, PaymentStatus.PAID);
  assert.equal(fetched.transactionId, "fake_txn_ORD-1");
});

test("the fake webhook is a real HMAC over the raw body", async () => {
  const payload = { order_reference: "ORD-1", status: "paid", amount_minor: 5000 };
  const raw = '{"order_reference": "ORD-1", "status": "paid", "amount_minor": 5000}';
  const signature = Signatures.hmacSha256Hex(raw, "fake-secret");

  const response = await handleWebhook(
    makeClient(),
    "fake",
    payload,
    { "X-Fake-Signature": signature },
    {},
    raw,
  );

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { status: "ok" });
});

test("a custom driver can be registered", () => {
  const client = makeClient();

  class NoopGateway extends FakeGateway {
    override readonly name: string = "noop";
  }

  client.register("noop", (config, transport) => new NoopGateway(config, transport));

  assert.equal(client.gateway("noop").name, "noop");
});

test("wire format keys match the PHP and Python packages", async () => {
  const result = await makeClient().gateway("fake").createPayment(PaymentRequest.fromAmount(1, "ORD-1"));

  assert.deepEqual(Object.keys(result.toJSON()).sort(), [
    "amount_minor",
    "currency",
    "extra",
    "gateway",
    "message",
    "order_reference",
    "redirect_url",
    "reference",
    "status",
    "transaction_id",
  ]);
  assert.equal(result.toJSON().status, "pending");
  assert.equal(JSON.parse(JSON.stringify(result)).amount_minor, 100);
});

test("request objects serialise with snake_case keys", () => {
  const request = PaymentRequest.fromAmount(12.5, "ORD-1", {
    description: "x",
    customer: Customer.make("Ismail Mohamed", "i@example.com", "01012345678"),
  });

  const payload = request.toJSON();

  assert.equal(payload.amount_minor, 1250);
  assert.equal(payload.order_reference, "ORD-1");
  assert.equal(payload.method, "card");
  assert.equal((payload.customer as Record<string, unknown>).name, "Ismail Mohamed");
  assert.equal(request.amount(), 12.5);
  assert.equal(request.currencyOr(), "EGP");
});

test("a customer name splits the way PHP does", () => {
  const one = Customer.make("Ismail");
  const two = Customer.make("Ismail Mohamed Ali");

  assert.equal(one.firstName, "Ismail");
  assert.equal(one.lastName, "Ismail");
  assert.equal(two.firstName, "Ismail");
  assert.equal(two.lastName, "Mohamed Ali");
});

test("a zero or negative amount is refused at construction", () => {
  assert.throws(() => new PaymentRequest({ amountMinor: 0, orderReference: "O" }), PaymentError);
  assert.throws(() => PaymentRequest.fromAmount(-1, "O"), PaymentError);
  assert.throws(
    () => PaymentRequest.fromAmount(1, "O", { method: "cash" as unknown as PaymentMethod }),
    PaymentError,
  );
});
