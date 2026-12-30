# egypt-payments

One Node API for Egyptian payment gateways. Write the checkout once, switch the gateway from config.

- **Paymob** — cards, wallets, BNPL, kiosk, hosted Unified Checkout
- **Kashier** — cards, wallets, **InstaPay**, BNPL, hosted payment sessions
- **Fawry** — Fawry reference numbers, cards, wallets, ValU
- **Geidea** — cards, wallets, BNPL, embedded checkout
- **Stripe** — for merchants whose legal entity is **outside Egypt** (Stripe does not onboard Egyptian businesses)
- **Fake** — a driver that never leaves the process, for tests and local development

Requires Node 18+. Zero dependencies: the transport is the `fetch` that ships with Node and the signatures use `node:crypto`. Ships as ESM and CommonJS with full TypeScript types.

This is the Node/TypeScript port of [`0x15b3f/laravel-egypt-payments`](https://github.com/0x15b3f/laravel-egypt-payments). Same drivers, same operations, same capability report, same environment variable names, same signature schemes, amounts in piasters inside and pounds at the boundary. The shared contract every port implements is in [`spec/API.md`](spec/API.md).

---

## Install

```bash
npm install egypt-payments
```

## The operations

Every driver implements the same contract. A driver that cannot do something rejects with `UnsupportedOperationError` instead of pretending it worked, and `capabilities()` says so up front.

| Operation | What it does |
| --- | --- |
| `createPayment()` | Hosted checkout. Resolves to a `PaymentResult` with a `redirectUrl` (or, for Geidea, a session id for its embedded checkout). |
| `createPaymentRequest()` | A payment request/link you send to the customer: an intention link, a Kashier session URL, a Fawry reference number. |
| `refund()` | Full or partial refund against a paid transaction. |
| `void()` | Cancel an authorized transaction before it is captured. Paymob and Kashier only; the others reject with `UnsupportedOperationError`. |
| `fetch()` | Ask the gateway for the current state of a payment. |
| `parseWebhook()` | Verify the signature and turn the gateway payload into a `WebhookEvent`. Synchronous: it is pure computation. |

Every operation that talks to a gateway returns a promise; `parseWebhook()` and `capabilities()` are synchronous.

## Quick start

```ts
import { Customer, EgyptPayments, PaymentRequest } from "egypt-payments";

const client = new EgyptPayments();          // reads the environment; pass config to override

const payment = await client.gateway("paymob").createPayment(
  PaymentRequest.fromAmount(
    250.5,                                   // pounds; converted to piasters internally
    "ORD-1001",
    {
      description: "Tera guide subscription",
      customer: Customer.make("Ismail Mohamed", "ismail@example.com", "01012345678"),
      returnUrl: "https://example.com/checkout/return",
      webhookUrl: "https://example.com/egypt-payments/webhook/paymob",
    },
  ),
);

console.log(payment.redirectUrl);            // send the customer here
```

`PaymentRequest.fromAmount()` takes pounds and stores piasters. If you already have piasters, build the request directly: `new PaymentRequest({ amountMinor: 25050, orderReference: "ORD-1001" })`. A zero or negative amount throws `PaymentError` at construction, not at the gateway.

Send a payment request instead of redirecting:

```ts
const request = await client.gateway("fawry").createPaymentRequest(paymentRequest);

console.log(request.reference);      // the Fawry reference number the customer pays at any outlet
console.log(request.redirectUrl);    // a payable link, for gateways that issue one
```

Refund and look up:

```ts
import { RefundRequest } from "egypt-payments";

const refund = await client.gateway("paymob").refund(RefundRequest.partial(transactionId, 5000)); // 50.00 EGP
console.log(refund.status.value);   // "partially_refunded"

const payment = await client.gateway("paymob").fetch(transactionId);
console.log(payment.status.value);  // "paid" | "failed" | "pending" | "refunded" | ...
```

Void an authorization that has not been captured yet:

```ts
import { VoidRequest } from "egypt-payments";

const voided = await client.gateway("paymob").void(VoidRequest.for(transactionId));
console.log(voided.status.value);   // "canceled"
```

Kashier addresses the order rather than the transaction, so pass the order reference when you have it:

```ts
await client.gateway("kashier").void(new VoidRequest({ transactionId, orderReference: "ORD-1001" }));
```

A void is not a refund: it cancels money that was authorized but never taken. Once the payment is captured, refund it instead. Check `capabilities().void` before offering it in a UI: it is `false` for Fawry, Geidea, Stripe and the fake driver.

## Types

Properties are camelCase, the way Node code expects, and `toJSON()` emits the same snake_case keys as the PHP and Python packages, so a stored row or a log line means the same thing in every port.

```ts
const payment = await client.gateway("fake").createPayment(
  PaymentRequest.fromAmount(250.5, "ORD-1001"),
);

payment.amountMinor;            // 25050
payment.orderReference;         // "ORD-1001"
payment.toJSON();               // { amount_minor: 25050, order_reference: "ORD-1001", ... }
JSON.stringify(payment);        // same snake_case keys, because toJSON() runs
```

The exported types: `Customer`, `PaymentRequest`, `PaymentResult`, `RefundRequest`, `RefundResult`, `VoidRequest`, `VoidResult`, `WebhookEvent`, `Capabilities`, `PaymentStatus`, `PaymentMethod`, plus the init interfaces (`PaymentRequestInit`, `CustomerInit`, …) for building them from plain objects.

`PaymentStatus` and `PaymentMethod` are classes with a `value` (`"paid"`, `"card"`), not TypeScript enums, so `PaymentStatus.PAID` is a real value with `isSuccessful()` and `isFinal()` on it, and `status.value` is the string that goes to a database.

## Webhooks

There is no framework glue to install. Take the raw body, the headers and the query string from whatever serves the request, and let the driver verify the signature:

```ts
import { EgyptPayments, InvalidSignatureError } from "egypt-payments";

const client = new EgyptPayments();

try {
  const event = client.parseWebhook(
    "paymob",              // the gateway name from the URL
    payload,               // the parsed JSON body
    headers,               // request headers (case-insensitive)
    query,                 // query string parameters
    rawBody,               // the exact bytes received
  );

  console.log(event.status.value, event.orderReference, event.amountMinor, event.verified);
} catch (error) {
  if (error instanceof InvalidSignatureError) return 401;
  throw error;
}
```

Or let `handleWebhook` do the status codes and the routing:

```ts
import { handleWebhook } from "egypt-payments";

const { status, body } = await handleWebhook(
  client,
  "paymob",
  payload,
  headers,
  query,
  rawBody,
  { onSuccess: (event) => markPaid(event.orderReference) },
);
// 200 {"status": "ok"} | 401 {"status": "invalid_signature"} | 422 {"status": "unsupported"}
```

Express, in one line:

```ts
import express from "express";
import { expressWebhookHandler } from "egypt-payments";

const app = express();
app.use(express.json({ verify: (req, _res, buffer) => { req.rawBody = buffer; } }));

app.post(
  "/egypt-payments/webhook/:gateway",
  expressWebhookHandler(client, { onSuccess: (event) => markPaid(event.orderReference) }),
);
```

Fastify, with the same core function:

```ts
import Fastify from "fastify";

const app = Fastify();
app.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
  request.rawBody = body;
  done(null, JSON.parse(body.toString()));
});

app.post("/egypt-payments/webhook/:gateway", async (request, reply) => {
  const { status, body } = await handleWebhook(
    client,
    (request.params as { gateway: string }).gateway,
    request.body as Record<string, unknown>,
    request.headers,
    request.query as Record<string, string>,
    request.rawBody as string,
  );
  return reply.code(status).send(body);
});
```

Rules the package follows, and your app should too:

- The browser redirect is **not** proof of payment. Only the signed webhook (or `fetch()`) is.
- Store the gateway transaction id and ignore repeated events for the same id.
- Answer `200` quickly; do slow work in a queue.
- Check `event.verified`. Geidea callbacks come back `verified: false` because Geidea does not document a callback signature: treat those as hints and reconcile with your own records.

## Capabilities

| Gateway | Hosted checkout | Payment request | Refund | Partial refund | Void | Status | Methods |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Paymob | yes | yes (checkout link) | yes | yes | yes | yes | cards, wallets, BNPL, kiosk |
| Kashier | yes | yes (session link) | yes | yes | yes | yes | cards, wallets, InstaPay, BNPL |
| Fawry | yes | yes (reference number) | yes | yes | no | yes | Fawry reference, cards, wallets, ValU |
| Geidea | embedded only | no | no | no | no | no | cards, wallets, BNPL, installments |
| Stripe | yes | yes | yes | yes | no | yes | cards, Apple Pay |
| Fake | yes | yes | yes | yes | no | yes | anything (no network) |

Ask a driver at runtime:

```ts
client.gateway("geidea").capabilities().toJSON();
```

Or see every driver at once:

```bash
npx egypt-payments check
```

It prints the capability table and which credentials each driver is still missing, and exits `1` when any driver is incomplete, so you can run it in CI.

## Configuration

Environment variables use the same names as the Laravel and Python packages, so one `.env` works for all of them:

```env
EGYPT_PAYMENTS_GATEWAY=paymob
EGYPT_PAYMENTS_CURRENCY=EGP
EGYPT_PAYMENTS_TIMEOUT=30
EGYPT_PAYMENTS_CONNECT_TIMEOUT=10

# Paymob
PAYMOB_SECRET_KEY=
PAYMOB_PUBLIC_KEY=
PAYMOB_API_KEY=
PAYMOB_HMAC_SECRET=
PAYMOB_INTEGRATION_ID_CARD=
PAYMOB_INTEGRATION_ID_WALLET=
PAYMOB_INTEGRATION_ID_BNPL=
PAYMOB_INTEGRATION_ID_KIOSK=

# Kashier
KASHIER_MERCHANT_ID=
KASHIER_API_KEY=
KASHIER_SECRET_KEY=
KASHIER_SANDBOX=true

# Fawry
FAWRY_MERCHANT_CODE=
FAWRY_SECURE_KEY=
FAWRY_SANDBOX=true
FAWRY_PAYMENT_METHOD=PAYATFAWRY

# Geidea
GEIDEA_PUBLIC_KEY=
GEIDEA_API_PASSWORD=
GEIDEA_REGION=egypt
GEIDEA_CALLBACK_URL=
GEIDEA_RETURN_URL=

# Stripe (non-Egyptian entity only)
STRIPE_SECRET=
STRIPE_WEBHOOK_SECRET=
```

Explicit config wins over the environment, and you can mix the two. Config keys are snake_case, the same as the other ports, so one config object works everywhere:

```ts
const client = new EgyptPayments({
  default: "kashier",
  currency: "EGP",
  http: { timeout: 30, connect_timeout: 10 },
  gateways: {
    kashier: {
      merchant_id: "MID-123-123",
      api_key: "...",
      secret_key: "...",
      sandbox: false,
    },
  },
});
```

The shorter form the spec shows works too: a top-level key that is not `default`, `currency`, `http` or `gateways` is read as that gateway's block.

```ts
const client = createEgyptPayments({ paymob: { secret_key: "sk_live_..." } });
```

Add your own driver with the same contract:

```ts
client.register("mygateway", (config, transport) => new MyGateway(config, transport));
```

## Gateway setup

### Paymob

1. Create a merchant account on the [Accept dashboard](https://accept.paymob.com).
2. Settings → **API Keys**: copy the **Secret key**, **Public key** and **API key**. Use the mode toggle at the top to get test or live values; the API key is shared.
3. Settings → **Payment Integrations**: copy the integration ID of each method you enabled (cards, wallets, BNPL, kiosk), per mode.
4. On each integration ID, set the **Webhook URL** to `https://your-app.example/egypt-payments/webhook/paymob` and the **Redirect URL** to your return page.

Docs: [credentials](https://developers.paymob.com/paymob-docs/need-help/setup-guides/getting-integration-credentials) · [create intention](https://developers.paymob.com/paymob-docs/intention-apis/create-intention.md) · [Unified Checkout](https://developers.paymob.com/paymob-docs/checkout-experiences/unified-checkout-redirection.md) · [refund](https://developers.paymob.com/paymob-docs/developers/manage-payment-apis/refund) · [transaction inquiry](https://developers.paymob.com/paymob-docs/developers/transaction-inquiry-apis/transaction-inquiry/by-transaction-id) · [HMAC for callbacks](https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac/hmac-transaction-callback)

Notes: the driver posts to `POST /v1/intention/` with `Authorization: Token <secret key>`, redirects to `https://eg.checkout.paymob.com/?publicKey=…&clientSecret=…`, refunds through `/api/acceptance/void_refund/refund`, voids through `/api/acceptance/void_refund/void` with the same token and only `transaction_id`, looks up through `/api/acceptance/transactions/{id}`, and verifies the callback HMAC-SHA512 over Paymob's fixed field order (a test asserts the exact string printed in Paymob's docs). Test and live keys only work with integration IDs of the same mode.

### Kashier

1. Create a merchant account; every account starts in **test** mode and works immediately.
2. Dashboard → Integrations: copy the **Payment API Key**, the **Secret Key** and the **Merchant ID** for test, then again for live after activation.
3. Add your server IPs to each live secret key's allow-list — a missing IP is the most common go-live failure.
4. Register the webhook URL (`https://your-app.example/egypt-payments/webhook/kashier`) or pass `webhookUrl` per payment (the driver sends `serverWebhook` for you).

Notes: test host `test-api.kashier.io`, live `api.kashier.io`; order operations on `test-fep` / `fep`. The webhook signature is HMAC-SHA256 with the Payment API Key over the alphabetically sorted `signatureKeys` as a query string — the tests use Kashier's own documented order-hash vector.

**InstaPay** is not a separate driver: it has no public merchant API of its own. Through Kashier you request it with `paymentMethod` `instapay`. Here, pass `PaymentMethod.INSTAPAY` and the driver asks Kashier for `allowedMethods=instapay`.

### Fawry

1. Sign a FawryPay merchant agreement — Fawry issues `merchantCode` and `secureKey`; there is no self-serve key page.
2. Set the return URL and the server-callback URL in your Fawry merchant profile.
3. Choose the flow with `FAWRY_PAYMENT_METHOD`: `PAYATFAWRY` (reference number the customer pays at any outlet), `CARD`, `WALLET` or `VALU`.

Notes: sandbox host `atfawry.fawrystaging.com`, production `www.atfawry.com`. Signatures are SHA-256 over comma-joined fields (charge, refund) and over concatenated fields for the v2 server callback, following Fawry's official SDK. **Fawry's documentation site was unreachable while this driver was written**, so treat Fawry as the driver to smoke-test first on a real account.

### Geidea

1. Create a merchant account and get the **public key** and **API password** for each mode from the Geidea portal.
2. Pick the region: Egypt `api.merchant.geidea.net`, KSA `api.ksamerchant.geidea.net`, UAE `api.geidea.ae`.
3. Geidea's checkout is an embedded JS component, not a redirect: the driver returns `session_id` and the checkout script URL in `result.extra`, and you pass the session id to `GeideaCheckout` on your page.

Notes: the session signature is `base64(HMAC-SHA256(publicKey + amount(2dp) + currency + merchantReferenceId + timestamp, apiPassword))` and requests use HTTP Basic with `publicKey:apiPassword`. Refunds, voids and status lookups are **not** implemented: Geidea does not publish those endpoints in its public checkout docs, so the driver rejects with `UnsupportedOperationError` instead of guessing. Callback signature verification is also undocumented publicly, so Geidea webhook events come back with `verified: false`.

### Stripe

Stripe **does not onboard businesses registered in Egypt**. Egypt is not on Stripe's supported-country list, and opening an account needs a legal entity, tax ID, physical location and a bank account in the country where the account is opened. The driver is here for developers whose entity is outside Egypt.

Docs: [supported countries](https://stripe.com/global) · [checkout sessions](https://docs.stripe.com/api/checkout/sessions/create) · [webhook signatures](https://docs.stripe.com/webhooks/signature)

Set `webhook_tolerance` (seconds) on the Stripe config if you want the driver to reject callbacks older than that window. It is off by default, like the PHP package.

### Aman

Not implemented, on purpose. Aman publishes no public developer API: `aman.eg/en/developer-guide` is a landing page without an API reference, and joining is a merchant/installment contract through their hotline.

## Money and phone numbers

Everything inside the package is an **integer number of piasters**; you pass pounds and it converts.

```ts
import { Amount, EgyptianPhone } from "egypt-payments";

Amount.toMinor(250.5);                     // 25050
Amount.format(25050);                      // "250.50" for gateways that want a decimal string
Amount.toMajor(25050);                     // 250.5
EgyptianPhone.normalize("01012345678");    // "+201012345678"
EgyptianPhone.isValid("01012345678");      // true
```

The conversion goes through the shortest decimal spelling of the number and integer arithmetic, so it rounds half up like PHP's `round()` and Python's `ROUND_HALF_UP`: `Amount.toMinor(0.125) === 13`, not the 12 that binary floating point would give.

## Testing your app without gateway credentials

```env
EGYPT_PAYMENTS_GATEWAY=fake
```

The fake driver creates deterministic payments, refunds and events with no network calls. Sign a fake webhook in your own tests:

```ts
import { Signatures, handleWebhook } from "egypt-payments";

const raw = '{"order_reference": "ORD-1", "status": "paid", "amount_minor": 5000}';
const signature = Signatures.hmacSha256Hex(raw, "fake-secret");

const { status, body } = await handleWebhook(
  client,
  "fake",
  JSON.parse(raw),
  { "X-Fake-Signature": signature },
  {},
  raw,
);
```

Run this package's suite:

```bash
npm install
npm test
```

The suite covers amount and phone helpers, Paymob's documented HMAC string, Kashier's documented order-hash vector, Geidea's signature formula, the Fawry callback signature, Stripe's `t=…,v1=…` scheme, request shaping for Paymob/Kashier/Fawry/Geidea/Stripe, the driver registry, the webhook handler and the Express adapter, the CLI, and the transport against a real local HTTP server.

## Node specifics

- **Promises, not callbacks.** Every gateway call returns a promise. `parseWebhook()` and `capabilities()` are synchronous because they never touch the network.
- **One timeout.** `fetch` has a single timeout, so `EGYPT_PAYMENTS_TIMEOUT` is enforced and `EGYPT_PAYMENTS_CONNECT_TIMEOUT` is accepted for config parity but not applied separately.
- **Dual build.** `import` gets `dist/esm`, `require` gets `dist/cjs`, and both share the same type definitions. Nothing in the package touches `window` or a bundler-specific API.
- **`PaymentRequest.for()`** exists in PHP and is spelled `fromAmount()` here (`for` is a reserved word). Same arguments, same behaviour.
- **Bring your own transport.** Pass `{ transport }` to the client to plug in a pooled agent, a proxy, or a recording transport in tests. Anything with `send(request): Promise<HttpResponse>` works.

## Security notes

- Keep secret keys and HMAC secrets in the environment, never in code that ships to a client.
- Only the signed webhook (or an explicit `fetch()`) decides that money moved.
- Signatures are compared in constant time (`crypto.timingSafeEqual`); this package does it for you.
- Geidea callbacks are unverified in this version; treat them as hints and reconcile.

## Known gaps

- **Fawry** is written from its official SDK and has never run against a real merchant account.
- **Geidea** has no refund, void or status, and its callbacks cannot be verified.
- **Void** works for Paymob (`POST /api/acceptance/void_refund/void`) and Kashier (`PUT /v3/orders/{orderId}` with `apiOperation: VOID`) and is advertised for both. Kashier only voids inside a same-day window; past it, use a refund.
- **Aman** is not implemented anywhere in this family of packages.
- Stripe is only for entities outside Egypt.

## License

MIT. See [LICENSE](LICENSE).
