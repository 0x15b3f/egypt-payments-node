# egypt-payments — one payment API, five languages

**Spec v1 — for approval. Nothing is built or published yet.**
Prepared 27 Dec 2026. Reference implementation: `0x15b3f/laravel-egypt-payments` v1.0.0 (PHP 8.2+, Laravel 10–13).

Goal: the same package, the same operations, the same gateway behaviour, published for Python, Node, Rust and .NET, next to the existing Laravel package. A developer writes the checkout once and reads the same docs in every language.

---

## 1. What gets published

| Language | Registry | Package name | How it is used | Name free? |
| --- | --- | --- | --- | --- |
| Python 3.9+ | PyPI | `egypt-payments` | `from egypt_payments import EgyptPayments` | yes (checked 27 Dec 2026) |
| Node 18+ / TypeScript | npm | `egypt-payments` | `import { EgyptPayments } from 'egypt-payments'` | yes |
| Rust 1.75+ | crates.io | `egypt-payments` | `use egypt_payments::EgyptPayments;` | yes |
| .NET 8+ | NuGet | `EgyptPayments` | `using EgyptPayments;` | yes |
| PHP 8.2+ / Laravel | Packagist | `0x15b3f/laravel-egypt-payments` | already published (v1.0.0) | live |

One name across the four new registries (`egypt-payments`); NuGet uses `EgyptPayments` because its convention is PascalCase and its ids are case-insensitive anyway.

## 2. Where the code lives

Recommended: **one new repo** `0x15b3f/egypt-payments` with

```
spec/            the contract + shared test fixtures (single source of truth)
python/  node/  rust/  dotnet/
```

The Laravel package keeps its own repo and links to this one. Reason: the four ports must stay identical, and one repo with one set of fixtures is what makes that testable instead of a promise. Each registry publishes from its own subdirectory.

Alternative if you prefer: five repos (`egypt-payments-python`, `-node`, `-rust`, `-dotnet`). It looks tidier on GitHub and is worse to keep in sync.

## 3. The contract

Every port exposes one client, one gateway per name, and the same operations.

| Concept | PHP (exists) | Python | Node | Rust | .NET |
| --- | --- | --- | --- | --- | --- |
| get a gateway | `EgyptPayments::gateway('paymob')` | `client.gateway("paymob")` | `client.gateway('paymob')` | `client.gateway("paymob")?` | `client.Gateway("paymob")` |
| hosted checkout | `createPayment()` | `create_payment()` | `createPayment()` | `create_payment().await` | `CreatePaymentAsync()` |
| send a payment request | `createPaymentRequest()` | `create_payment_request()` | `createPaymentRequest()` | `create_payment_request().await` | `CreatePaymentRequestAsync()` |
| refund | `refund()` | `refund()` | `refund()` | `refund().await` | `RefundAsync()` |
| look up a payment | `fetch()` | `fetch()` | `fetch()` | `fetch().await` | `FetchAsync()` |
| verify a webhook | `parseWebhook()` | `parse_webhook()` | `parseWebhook()` | `parse_webhook()` | `ParseWebhookAsync()` |
| what it supports | `capabilities()` | `capabilities()` | `capabilities()` | `capabilities()` | `Capabilities()` |

**Names follow each language's convention** (camelCase in PHP/Node, snake_case in Python/Rust, PascalCase in .NET). Same words, same order, same meaning. If you want the identifiers literally identical across languages, say so and I will use the PHP spelling everywhere — I recommend idiomatic, because `create_payment` in Python and `CreatePaymentAsync` in .NET are what developers there expect.

**Async is idiomatic, not optional:** Node returns promises, Python ships both a sync client and an `AsyncEgyptPayments`, .NET methods end in `Async` and take a `CancellationToken`, Rust is `async` on tokio + reqwest. PHP stays synchronous.

**Wire format is identical everywhere:** every `to_dict()` / `toJSON()` / `ToJson()` emits the same snake_case keys, so one webhook row, one log line and one fixture file mean the same thing in all five languages.

## 4. Types (same names, same fields, same JSON keys)

- **PaymentRequest** — `amount_minor` (int, piasters), `order_reference`, `description`, `customer`, `method`, `return_url`, `webhook_url`, `locale`, `metadata`, `currency`, `items`, `expires_at`. Built from pounds via a helper (`PaymentRequest.for(250.50, "ORD-1", ...)`) that converts to piasters and rejects zero or negative amounts.
- **Customer** — `name`, `email`, `phone`, `address`, `city`, `country` (default `EG`), plus `first_name`, `last_name`, `normalized_phone`.
- **PaymentResult** — `gateway`, `status`, `order_reference`, `reference`, `transaction_id`, `redirect_url`, `amount_minor`, `currency`, `message`, `extra`, `raw`.
- **RefundRequest** — `transaction_id`, `amount_minor` (null = full refund), `reason`, `order_reference`; `RefundRequest.full()` / `.partial()`.
- **RefundResult** — `gateway`, `status`, `refund_id`, `amount_minor`, `message`, `raw`.
- **VoidRequest** — `transaction_id`, `order_reference` (Kashier addresses the order by it, falling back to the transaction id).
- **VoidResult** — `gateway`, `status`, `transaction_id`, `message`, `raw`; `is_successful()` = canceled or pending.
- **WebhookEvent** — `gateway`, `status`, `order_reference`, `transaction_id`, `amount_minor`, `currency`, `event`, `verified`, `message`, `raw`.
- **Capabilities** — `hosted_checkout`, `payment_request`, `refund`, `partial_refund`, `void`, `status`, `methods`, `notes`.
- **PaymentStatus** — `pending`, `authorized`, `paid`, `failed`, `canceled`, `refunded`, `partially_refunded`, `expired`, `unknown`; `is_successful()` = paid or authorized.
- **PaymentMethod** — `card`, `wallet`, `instapay`, `kiosk`, `bnpl`, `valu`, `aman`, `bank_installments`, `apple_pay`.

**Money:** integers of piasters inside every port, always. `Amount.to_minor(250.50) == 25050`, `format(25050) == "250.50"` for the gateways that want a decimal string. `EgyptianPhone.normalize("01012345678") == "+201012345678"`.

## 5. Gateways — behaviour each port must reproduce exactly

Six drivers in every language, same names: `paymob`, `kashier`, `fawry`, `geidea`, `stripe`, `fake`.

| Gateway | Checkout | Request | Refund | Void | Status | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| paymob | yes | yes (checkout link) | yes, full + partial | yes | yes | cards, wallets, BNPL, kiosk |
| kashier | yes | yes (session link) | yes, full + partial | yes | yes | cards, wallets, InstaPay, BNPL |
| fawry | yes | yes (reference number) | yes | no | yes | reference number, cards, wallets, ValU |
| geidea | embedded only | no | no | no | no | cards, wallets, BNPL, installments |
| stripe | yes | yes | yes, full + partial | no | yes | non-Egyptian entity only |
| fake | yes | yes | yes | no | yes | no network, for tests |

An operation a gateway cannot do throws `UnsupportedOperation` — never a fake success. `capabilities()` says so up front.

Endpoints and signature schemes are the ones already in the PHP package (it is the reference; each port copies its request shaping and its signature string, not its style):

- **Paymob** — `POST /v1/intention/` with `Authorization: Token <secret_key>`, redirect to `https://eg.checkout.paymob.com/?publicKey=…&clientSecret=…`; refund `POST /api/acceptance/void_refund/refund`; void `POST /api/acceptance/void_refund/void` with `transaction_id` only; lookup `GET /api/acceptance/transactions/{id}`; webhook = HMAC-SHA512 hex over Paymob's fixed field order.
- **Kashier** — `POST /v3/payment/sessions` on `test-api`/`api.kashier.io`; lookup `GET /v3/payment/sessions/{ref}`; order update `PUT /v3/orders/{id}` on `test-fep`/`fep` for refund (`apiOperation: REFUND`) and void (`apiOperation: VOID`, same-day window only); webhook = HMAC-SHA256 with the payment API key over the alphabetically sorted `signatureKeys` query string.
- **Fawry** — `POST /fawrypay-api/api/payments/init` on `atfawry.fawrystaging.com` / `www.atfawry.com`; SHA-256 over comma-joined charge and refund fields; v2 server callback over concatenated fields.
- **Geidea** — `POST /payment-intent/api/v2/direct/session` on `api.merchant.geidea.net` (Egypt), `api.ksamerchant.geidea.net` (KSA), `api.geidea.ae` (UAE); HTTP Basic `publicKey:apiPassword`; signature `base64(HMAC-SHA256(publicKey + amount(2dp) + currency + merchantReferenceId + timestamp, apiPassword))`; returns a `session_id` and the checkout script URL for the embedded component. Refund, void and status are not implemented (Geidea does not publish them), and callbacks come back `verified = false`.
- **Stripe** — `POST /v1/checkout/sessions` and `POST /v1/refunds` (form-encoded, bearer token), lookup `GET /v1/checkout/sessions/{id}`, webhook `t=…,v1=…` HMAC-SHA256 with a timestamp tolerance.
- **Fake** — deterministic results with no network; a webhook is `HMAC-SHA256(raw body, fake secret)` in the `X-Fake-Signature` header, so tests can sign one.
- **Aman** — not implemented anywhere, on purpose: it publishes no public developer API.

The known gaps carry over unchanged, in every language: Fawry is written from its official SDK but never run against a real account; Geidea has no refund or status and its callbacks are unverified.

## 6. Configuration

Same env var names as the Laravel package, so one `.env` works for every port: `EGYPT_PAYMENTS_GATEWAY`, `EGYPT_PAYMENTS_CURRENCY`, `PAYMOB_SECRET_KEY`, `PAYMOB_HMAC_SECRET`, `KASHIER_MERCHANT_ID`, `FAWRY_MERCHANT_CODE`, `GEIDEA_PUBLIC_KEY`, `STRIPE_SECRET`, and the rest as in the current README.

Each port also accepts explicit config: `EgyptPayments(config_dict)` in Python, `createEgyptPayments({ paymob: {...} })` in Node, a builder in Rust, `services.AddEgyptPayments(configuration)` in .NET. Env is the fallback, never the only way. Default gateway is `paymob`, default currency `EGP`, HTTP timeout 30s / connect 10s.

## 7. Errors

Four types, same names, in every port: `PaymentError` (base), `GatewayRequestError` (non-2xx from a gateway; carries status code and response body), `InvalidSignatureError`, `UnsupportedOperationError`. Missing config raises `PaymentError` naming the key. No port ever throws a bare language exception for a gateway failure.

## 8. Webhooks

`parse_webhook(payload, headers, query, raw_body)` verifies the gateway's signature in constant time and returns a `WebhookEvent`. Invalid signature → `InvalidSignatureError`. Headers are matched case-insensitively.

Framework glue, since only PHP ships inside a framework:

- Laravel (exists): `POST /egypt-payments/webhook/{gateway}`, 401 on bad signature, 422 on unsupported, events dispatched.
- Node: an exported handler for Express/Fastify that returns 200/401 and a callback per status.
- Python: framework-free `parse_webhook`, plus short FastAPI, Flask and Django snippets in the docs.
- .NET: `app.MapEgyptPaymentsWebhook("/egypt-payments/webhook")` on ASP.NET Core minimal APIs.
- Rust: `parse_webhook` plus an axum example.

Rule kept in every port: the browser redirect is not proof of payment; only a verified webhook or `fetch()` decides that money moved.

## 9. How "same behaviour" is proven

`spec/fixtures/` holds language-neutral JSON that every port's test suite must pass:

- amount and phone conversion vectors,
- the per-gateway request the driver must send (method, path, headers, body) for the same input,
- signature vectors for every gateway: the documented valid one plus a tampered one that must fail,
- status mapping tables (gateway raw status → `PaymentStatus`).

A port is done when it passes the shared fixtures, its own unit tests, and the fake-driver end-to-end flow. This is what stops five codebases from drifting apart silently.

## 10. Versions and publishing

- All four new ports start at **1.0.0**, matching the Laravel package; feature versions move together.
- Every port ships: README (English, with an Arabic version like the current package), CHANGELOG, LICENSE (MIT), SECURITY.md.
- **Publishing needs accounts that only you can create:** PyPI API token, an npm account with 2FA, crates.io (GitHub login + token + verified email), NuGet.org (Microsoft account + API key). Nothing is published until you have seen each port and those credentials exist.
- Nothing gets pushed to a registry, and no repo is made public, without your word on that specific port.

## 11. Order of work

1. This spec + the shared fixtures. **← you are here**
2. Python — biggest reach, simplest to get right. Shown to you before anything else.
3. Node / TypeScript — with types, so TS users get the same shape.
4. .NET — the NuGet package, async API.
5. Rust — last, because it is the smallest audience and the most work per line.

Each port is roughly the size of the Laravel package today: six drivers, one test suite, about 3,000 lines including tests. It is real work per language, not a wrapper.

## 12. Not in scope for v1

Saved cards and recurring charges, direct InstaPay (it only exists through Kashier), Aman (no public API), any UI, any database layer, any framework beyond the glue listed above.

## 13. What I need from you

1. **Names** — `egypt-payments` on PyPI, npm and crates.io, `EgyptPayments` on NuGet. All free today. Confirm or change.
2. **One repo or five** — I recommend one repo with `spec/`, `python/`, `node/`, `rust/`, `dotnet/`.
3. **Identifier style** — idiomatic per language (my recommendation) or the PHP spelling everywhere.
4. **Order** — Python → Node → .NET → Rust, or a different priority.

The registry accounts can wait until the first port is ready; I will tell you exactly which account to create for each.
