# Changelog

## 1.0.0 - unreleased

First release. The Node/TypeScript port of `0x15b3f/laravel-egypt-payments`, with
the same drivers, the same operations and the same wire format.

- One `Gateway` contract: hosted checkout, payment request, refund, status, webhook parsing.
- Drivers: Paymob, Kashier (cards, wallets, InstaPay), Fawry, Geidea, Stripe, and a fake driver for tests.
- Per-gateway signature verification: Paymob HMAC-SHA512 field order, Kashier sorted `signatureKeys`,
  Fawry v2 callback, Stripe `t=…,v1=…`, and the fake driver's `X-Fake-Signature`.
- `handleWebhook()` returns 200 / 401 / 422 and routes to success, pending or failure;
  `expressWebhookHandler()` wires it into Express in one line.
- Dual ESM + CommonJS build with TypeScript declarations, and no runtime dependencies:
  `fetch` for HTTP, `node:crypto` for signatures.
- `npx egypt-payments check` prints each gateway's capabilities and missing keys.
- Tests cover Paymob's documented HMAC string, Kashier's documented order hash, Geidea's signature
  formula, the Fawry callback signature and Stripe's header scheme, plus the request each driver sends.
