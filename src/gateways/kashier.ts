/**
 * Kashier: payment sessions (hosted checkout) + Direct API order operations.
 *
 * Docs:
 *   https://developers.kashier.io/docs/api-reference/payment-sessions/createPaymentSession
 *   https://developers.kashier.io/docs/direct-api/hashing
 *   https://developers.kashier.io/docs/webhooks
 *   https://developers.kashier.io/docs/accept-payments/instapay
 */

import { PaymentMethod, PaymentStatus } from "../enums.js";
import { InvalidSignatureError, PaymentError } from "../errors.js";
import { Amount, Signatures, phpStr, pyQuote } from "../support.js";
import type { HeaderBag, QueryBag } from "../transport.js";
import {
  Capabilities,
  PaymentRequest,
  PaymentResult,
  RefundRequest,
  RefundResult,
  VoidRequest,
  VoidResult,
  WebhookEvent,
} from "../types.js";
import { Gateway, asText, asTextOrNull, dig, filtered, isRecord } from "./base.js";

export class KashierGateway extends Gateway {
  override readonly name: string = "kashier";

  // ----------------------------------------------------------------- checkout

  override async createPayment(request: PaymentRequest): Promise<PaymentResult> {
    return this.sessionResult(request, await this.createSession(request));
  }

  override async createPaymentRequest(request: PaymentRequest): Promise<PaymentResult> {
    // A Kashier session URL is a payable link: send it and the customer pays on it.
    return this.createPayment(request);
  }

  private async createSession(request: PaymentRequest): Promise<Record<string, unknown>> {
    const expireAt = request.expiresAt ?? defaultExpiry();

    const payload = filtered({
      expireAt,
      maxFailureAttempts: 3,
      paymentType: "credit",
      amount: Amount.format(request.amountMinor),
      currency: request.currencyOr(String(this.config("currency", "EGP"))),
      order: request.orderReference,
      merchantId: this.requireConfig("merchant_id"),
      merchantRedirect: request.returnUrl,
      serverWebhook: request.webhookUrl,
      display: request.locale ?? String(this.config("display", "en")),
      type: "one-time",
      allowedMethods: allowedMethods(request.method),
      description: request.description,
      enable3DS: true,
      customer:
        request.customer === null
          ? null
          : filtered({
              email: request.customer.email,
              reference: request.customer.phone,
            }),
    });

    const response = this.ensureSuccessful(
      await this.request("POST", `${this.apiUrl()}/v3/payment/sessions`, {
        headers: this.authHeaders(),
        jsonBody: payload,
      }),
      "Kashier payment session",
    );

    return response.jsonObject();
  }

  private sessionResult(
    request: PaymentRequest,
    session: Record<string, unknown>,
  ): PaymentResult {
    const url = session.sessionUrl;
    if (url === null || url === undefined) {
      throw new PaymentError("Kashier did not return a sessionUrl.");
    }

    return new PaymentResult({
      gateway: this.name,
      status: PaymentStatus.PENDING,
      orderReference: request.orderReference,
      reference: asTextOrNull(session._id),
      redirectUrl: String(url),
      amountMinor: request.amountMinor,
      currency: request.currencyOr("EGP"),
      message: "Payment session created",
      raw: session,
    });
  }

  // ------------------------------------------------------------- refund/fetch

  override async refund(request: RefundRequest): Promise<RefundResult> {
    const orderId = request.orderReference ?? request.transactionId;

    const body: Record<string, unknown> = {
      apiOperation: "REFUND",
      merchantId: this.requireConfig("merchant_id"),
    };
    if (request.amountMinor !== null) {
      body.transaction = { amount: Amount.toMajor(request.amountMinor) };
    }

    const response = this.ensureSuccessful(
      await this.request("PUT", `${this.fepUrl()}/v3/orders/${pyQuote(String(orderId))}`, {
        headers: this.authHeaders(),
        jsonBody: body,
      }),
      "Kashier refund",
    );

    const data = response.jsonObject();

    return new RefundResult({
      gateway: this.name,
      status: request.isPartial ? PaymentStatus.PARTIALLY_REFUNDED : PaymentStatus.REFUNDED,
      refundId: asTextOrNull(data.transactionId),
      amountMinor: request.amountMinor,
      message: asText(data.status, "Refund submitted"),
      raw: data,
    });
  }

  // Same order endpoint as the refund above; only apiOperation differs.
  override async void(request: VoidRequest): Promise<VoidResult> {
    const orderId = request.orderReference ?? request.transactionId;

    const response = this.ensureSuccessful(
      await this.request("PUT", `${this.fepUrl()}/v3/orders/${pyQuote(String(orderId))}`, {
        headers: this.authHeaders(),
        jsonBody: { apiOperation: "VOID" },
      }),
      "Kashier void",
    );

    const data = response.jsonObject();
    const status = asText(dig(data, "status", dig(data, "response.status", ""))).toUpperCase();
    const failed = ["FAILURE", "FAILED", "DECLINED", "REJECTED"].includes(status);

    return new VoidResult({
      gateway: this.name,
      status: failed ? PaymentStatus.FAILED : PaymentStatus.CANCELED,
      transactionId: request.transactionId,
      message: status || "Order voided",
      raw: data,
    });
  }

  override async fetch(reference: string): Promise<PaymentResult> {
    const response = this.ensureSuccessful(
      await this.request("GET", `${this.apiUrl()}/v3/payment/sessions/${pyQuote(String(reference))}`, {
        headers: this.authHeaders(),
      }),
      "Kashier session lookup",
    );

    const data = response.jsonObject();
    const status = String(data.status ?? "").toUpperCase();

    const mapped =
      {
        PAID: PaymentStatus.PAID,
        CAPTURED: PaymentStatus.PAID,
        SUCCESS: PaymentStatus.PAID,
        FAILED: PaymentStatus.FAILED,
        DECLINED: PaymentStatus.FAILED,
        REJECTED: PaymentStatus.FAILED,
        CANCELLED: PaymentStatus.CANCELED,
        CANCELED: PaymentStatus.CANCELED,
        VOIDED: PaymentStatus.CANCELED,
        REFUNDED: PaymentStatus.REFUNDED,
        EXPIRED: PaymentStatus.EXPIRED,
      }[status] ?? PaymentStatus.PENDING;

    return new PaymentResult({
      gateway: this.name,
      status: mapped,
      orderReference: asText(dig(data, "paymentParams.order")),
      reference: asText(data._id) || reference,
      amountMinor: Amount.toMinor(Number(dig(data, "paymentParams.amount", 0) ?? 0)),
      currency: String(dig(data, "paymentParams.currency", "EGP")),
      raw: data,
    });
  }

  // ----------------------------------------------------------------- webhook

  override parseWebhook(
    payload: Record<string, unknown>,
    headers?: HeaderBag,
    query?: QueryBag,
    _rawBody?: string | Uint8Array,
  ): WebhookEvent {
    const data = isRecord(payload.data) ? payload.data : payload;

    let given: string | undefined =
      data.signature === undefined ? undefined : asText(data.signature);
    if (given === undefined) given = this.header(headers, "x-kashier-signature");
    if (given === undefined) given = query?.signature;

    if (!Signatures.equals(this.webhookSignature(data), given ?? null)) {
      throw InvalidSignatureError.forGateway(this.name);
    }

    const status = String(data.status ?? "").toUpperCase();
    const event = String(payload.event ?? "pay");

    let mapped: PaymentStatus;
    if (event === "refund" || event === "partial_refund") {
      mapped =
        event === "partial_refund" ? PaymentStatus.PARTIALLY_REFUNDED : PaymentStatus.REFUNDED;
    } else if (status === "SUCCESS") {
      mapped = PaymentStatus.PAID;
    } else if (status === "FAILURE") {
      mapped = PaymentStatus.FAILED;
    } else if (status === "PENDING") {
      mapped = PaymentStatus.PENDING;
    } else {
      mapped = PaymentStatus.UNKNOWN;
    }

    return new WebhookEvent({
      gateway: this.name,
      status: mapped,
      orderReference: asText(data.merchantOrderId),
      transactionId: asTextOrNull(data.transactionId),
      amountMinor: Amount.toMinor(Number(data.amount ?? 0)),
      currency: String(data.currency ?? "EGP"),
      event,
      verified: true,
      message: asText(dig(data, "transactionResponseMessage.en")),
      raw: payload,
    });
  }

  /** HMAC-SHA256 with the Payment API Key over the sorted `signatureKeys` query string. */
  webhookSignature(data: Record<string, unknown>): string {
    const keys = data.signatureKeys;
    if (!Array.isArray(keys) || keys.length === 0) {
      throw new PaymentError("Kashier webhook payload has no signatureKeys array.");
    }

    const pairs = keys
      .map((item) => String(item))
      .sort()
      .map((key) => `${key}=${pyQuote(phpStr(data[key]))}`);

    return Signatures.hmacSha256Hex(pairs.join("&"), this.requireConfig("api_key"));
  }

  /** Kashier's hosted-checkout order hash: HMAC-SHA256 over `/?payment=mid.order.amount.currency`. */
  orderHash(
    merchantId: string,
    orderId: string,
    amount: string,
    currency: string,
    customerReference = "",
  ): string {
    let path = `/?payment=${merchantId}.${orderId}.${amount}.${currency}`;
    if (customerReference !== "") {
      path += `.${customerReference}`;
    }

    return Signatures.hmacSha256Hex(path, this.requireConfig("api_key"));
  }

  // ----------------------------------------------------------------- helpers

  private authHeaders(): Record<string, string> {
    return {
      Authorization: this.requireConfig("secret_key"),
      "api-key": this.requireConfig("api_key"),
    };
  }

  private apiUrl(): string {
    return this.sandbox() ? "https://test-api.kashier.io" : "https://api.kashier.io";
  }

  private fepUrl(): string {
    return this.sandbox() ? "https://test-fep.kashier.io" : "https://fep.kashier.io";
  }

  override capabilities(): Capabilities {
    return new Capabilities({
      hostedCheckout: true,
      paymentRequest: true,
      refund: true,
      partialRefund: true,
      void: true,
      status: true,
      methods: [
        PaymentMethod.CARD,
        PaymentMethod.WALLET,
        PaymentMethod.INSTAPAY,
        PaymentMethod.BNPL,
      ],
      notes: [
        "InstaPay is collected through Kashier (allowedMethods=instapay); it has no separate driver.",
        "A session URL is a payable link, so payment requests reuse the checkout session.",
      ],
    });
  }
}

/** Kashier wants `2024-02-21T05:16:48Z`: UTC, seconds, no milliseconds. */
function defaultExpiry(): string {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  return tomorrow.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function allowedMethods(method: PaymentMethod): string {
  if (method.equals(PaymentMethod.WALLET)) return "wallet";
  if (method.equals(PaymentMethod.INSTAPAY)) return "instapay";
  return "card,wallet";
}
