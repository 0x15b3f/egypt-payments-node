/**
 * Geidea: create session, then hand the session id to Geidea's checkout JS.
 *
 * Docs:
 *   https://docs.geidea.net/docs/geidea-checkout-v2 (session + signature + hosts)
 *   https://docs.geidea.net/reference/create-session-v2-1 (Create Session API)
 *
 * Geidea has no hosted redirect URL in this flow: the customer pays inside the
 * Geidea checkout component on your page, so `createPayment()` returns the
 * session id and the checkout script URL instead of a redirect URL.
 */

import { PaymentMethod, PaymentStatus } from "../enums.js";
import { PaymentError } from "../errors.js";
import { Amount, Signatures, pyQuote } from "../support.js";
import type { HeaderBag, QueryBag } from "../transport.js";
import { Capabilities, PaymentRequest, PaymentResult, WebhookEvent } from "../types.js";
import { Gateway, asText, dig, filtered } from "./base.js";

export class GeideaGateway extends Gateway {
  override readonly name: string = "geidea";

  static readonly HOSTS: Record<string, string> = {
    egypt: "https://api.merchant.geidea.net",
    ksa: "https://api.ksamerchant.geidea.net",
    uae: "https://api.geidea.ae",
  };

  static readonly HPP: Record<string, string> = {
    egypt: "https://www.merchant.geidea.net/hpp/geideaCheckout.min.js",
    ksa: "https://www.ksamerchant.geidea.net/hpp/geideaCheckout.min.js",
    uae: "https://payments.geidea.ae/hpp/geideaCheckout.min.js",
  };

  // ----------------------------------------------------------------- checkout

  override async createPayment(request: PaymentRequest): Promise<PaymentResult> {
    const timestamp = isoTimestamp();
    const amount = Amount.format(request.amountMinor);
    const currency = request.currencyOr(String(this.config("currency", "EGP")));
    const publicKey = this.requireConfig("public_key");
    const customer = request.customer;

    const payload = filtered({
      amount: Number(amount),
      currency,
      timestamp,
      merchantReferenceId: request.orderReference,
      signature: this.signature(publicKey, amount, currency, request.orderReference, timestamp),
      paymentOperation: "Pay",
      language: request.locale ?? String(this.config("language", "en")),
      callbackUrl: request.webhookUrl ?? this.config("callback_url"),
      returnUrl: request.returnUrl ?? this.config("return_url"),
      description: request.description,
      customer:
        customer === null
          ? null
          : filtered({
              email: customer.email,
              phoneNumber: customer.normalizedPhone(),
              firstName: customer.firstName,
              lastName: customer.lastName,
            }),
    });

    const credentials = Buffer.from(
      `${publicKey}:${this.requireConfig("api_password")}`,
      "utf8",
    ).toString("base64");

    const response = this.ensureSuccessful(
      await this.request("POST", `${this.baseUrl()}/payment-intent/api/v2/direct/session`, {
        headers: { Authorization: `Basic ${credentials}` },
        jsonBody: payload,
      }),
      "Geidea create session",
    );

    const data = response.jsonObject();
    const sessionId = dig(data, "session.id");

    if (sessionId === null || sessionId === undefined) {
      throw new PaymentError(
        `Geidea did not return a session id: ${JSON.stringify(data).slice(0, 200)}`,
      );
    }

    return new PaymentResult({
      gateway: this.name,
      status: PaymentStatus.PENDING,
      orderReference: request.orderReference,
      reference: asText(sessionId),
      amountMinor: request.amountMinor,
      currency,
      message: asText(data.detailedResponseMessage, "Session created"),
      raw: data,
      extra: {
        session_id: asText(sessionId),
        checkout_script: this.hppScript(),
        redirect_url: this.hppUrl(asText(sessionId)),
      },
    });
  }

  // ----------------------------------------------------------------- webhook

  override parseWebhook(
    payload: Record<string, unknown>,
    _headers?: HeaderBag,
    _query?: QueryBag,
    _rawBody?: string | Uint8Array,
  ): WebhookEvent {
    // Geidea posts the order result to callbackUrl; it carries the order id and
    // responseCode. Signature verification of the callback is not documented
    // publicly, so the event is marked unverified instead of pretending.
    const code = asText(payload.responseCode ?? payload.detailedResponseCode);

    return new WebhookEvent({
      gateway: this.name,
      status: code === "000" ? PaymentStatus.PAID : PaymentStatus.FAILED,
      orderReference: asText(payload.merchantReferenceId),
      transactionId: payload.orderId === null || payload.orderId === undefined
        ? null
        : asText(payload.orderId),
      amountMinor: Amount.toMinor(Number(payload.amount ?? 0)),
      currency: String(payload.currency ?? "EGP"),
      event: "callback",
      verified: false,
      message: asText(payload.detailedResponseMessage),
      raw: payload,
    });
  }

  // ----------------------------------------------------------------- helpers

  /** base64(HMAC-SHA256(publicKey + amount(2dp) + currency + merchantReferenceId + timestamp, apiPassword)). */
  signature(
    publicKey: string,
    amount: string,
    currency: string,
    merchantReferenceId: string,
    timestamp: string,
  ): string {
    const data = publicKey + Number(amount).toFixed(2) + currency + merchantReferenceId + timestamp;
    return Signatures.hmacSha256Base64(data, this.requireConfig("api_password"));
  }

  private hppUrl(sessionId?: string | null): string | null {
    const base = this.config("hpp_url");
    if (typeof base !== "string" || base === "") return null;
    if (sessionId === undefined || sessionId === null) return base;

    return `${base.replace(/\/+$/, "")}?sessionId=${pyQuote(sessionId)}`;
  }

  private hppScript(): string {
    const region = String(this.config("region", "egypt")).toLowerCase();
    return GeideaGateway.HPP[region] ?? GeideaGateway.HPP.egypt!;
  }

  private baseUrl(): string {
    const configured = this.config("base_url");
    if (typeof configured === "string" && configured !== "") {
      return configured.replace(/\/+$/, "");
    }

    const region = String(this.config("region", "egypt")).toLowerCase();
    return GeideaGateway.HOSTS[region] ?? GeideaGateway.HOSTS.egypt!;
  }

  override capabilities(): Capabilities {
    return new Capabilities({
      hostedCheckout: true,
      paymentRequest: false,
      refund: false,
      partialRefund: false,
      void: false,
      status: false,
      methods: [
        PaymentMethod.CARD,
        PaymentMethod.WALLET,
        PaymentMethod.BNPL,
        PaymentMethod.BANK_INSTALLMENTS,
      ],
      notes: [
        "Checkout is embedded through Geidea's JS component (GeideaCheckout) using the returned session id; there is no hosted redirect URL.",
        "Refunds, voids and status lookups are not exposed in this version because Geidea does not publish those endpoints in its public checkout docs.",
        "Callback signature verification is not publicly documented; webhook events are returned with verified=false.",
      ],
    });
  }
}

/** Geidea wants `2024-02-21T05:16:48.000Z`: UTC, milliseconds, Z. */
function isoTimestamp(): string {
  return new Date().toISOString();
}
