/** A gateway that never leaves the process, for tests and local development. */

import { PaymentMethod, PaymentStatus } from "../enums.js";
import { InvalidSignatureError } from "../errors.js";
import { Signatures, pyQuote } from "../support.js";
import type { HeaderBag, QueryBag } from "../transport.js";
import {
  Capabilities,
  PaymentRequest,
  PaymentResult,
  RefundRequest,
  RefundResult,
  WebhookEvent,
} from "../types.js";
import { Gateway, asText, asTextOrNull } from "./base.js";

export class FakeGateway extends Gateway {
  override readonly name: string = "fake";

  override async createPayment(request: PaymentRequest): Promise<PaymentResult> {
    return new PaymentResult({
      gateway: this.name,
      status: PaymentStatus.PENDING,
      orderReference: request.orderReference,
      reference: `fake_${request.orderReference}`,
      redirectUrl: `https://fake.test/checkout/${pyQuote(String(request.orderReference))}`,
      amountMinor: request.amountMinor,
      currency: request.currencyOr("EGP"),
      message: "Fake payment created",
      raw: { order: request.orderReference },
    });
  }

  override async createPaymentRequest(request: PaymentRequest): Promise<PaymentResult> {
    return this.createPayment(request);
  }

  override async refund(request: RefundRequest): Promise<RefundResult> {
    return new RefundResult({
      gateway: this.name,
      status: request.isPartial ? PaymentStatus.PARTIALLY_REFUNDED : PaymentStatus.REFUNDED,
      refundId: `fake_refund_${request.transactionId}`,
      amountMinor: request.amountMinor,
      message: "Fake refund",
    });
  }

  override async fetch(reference: string): Promise<PaymentResult> {
    return new PaymentResult({
      gateway: this.name,
      status: PaymentStatus.PAID,
      orderReference: reference,
      reference,
      transactionId: `fake_txn_${reference}`,
      amountMinor: 0,
      currency: "EGP",
    });
  }

  override parseWebhook(
    payload: Record<string, unknown>,
    headers?: HeaderBag,
    _query?: QueryBag,
    rawBody?: string | Uint8Array,
  ): WebhookEvent {
    const body = rawText(rawBody, payload);
    const expected = Signatures.hmacSha256Hex(
      body,
      String(this.config("secret", "fake-secret")),
    );
    const given = this.header(headers, "x-fake-signature");

    if (!Signatures.equals(expected, given ?? null)) {
      throw InvalidSignatureError.forGateway(this.name);
    }

    return new WebhookEvent({
      gateway: this.name,
      status: PaymentStatus.parse(payload.status ?? "paid"),
      orderReference: asText(payload.order_reference),
      transactionId: asTextOrNull(payload.transaction_id),
      amountMinor: Number(payload.amount_minor ?? 0),
      currency: String(payload.currency ?? "EGP"),
      event: "payment",
      verified: true,
      raw: payload,
    });
  }

  override capabilities(): Capabilities {
    return new Capabilities({
      hostedCheckout: true,
      paymentRequest: true,
      refund: true,
      partialRefund: true,
      void: false,
      status: true,
      methods: [PaymentMethod.CARD, PaymentMethod.WALLET, PaymentMethod.INSTAPAY],
      notes: ["Test double: no network calls, no real money."],
    });
  }
}

function rawText(rawBody: string | Uint8Array | undefined, payload: Record<string, unknown>): string {
  if (typeof rawBody === "string") return rawBody;
  if (rawBody instanceof Uint8Array) return new TextDecoder().decode(rawBody);
  return JSON.stringify(payload);
}
