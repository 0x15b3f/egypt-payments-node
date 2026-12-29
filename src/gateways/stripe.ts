/**
 * Stripe: Checkout Sessions + webhook signature verification.
 *
 * Docs:
 *   https://docs.stripe.com/api/checkout/sessions/create
 *   https://docs.stripe.com/webhooks/signature
 *
 * Stripe does not onboard businesses registered in Egypt: Egypt is not on the
 * supported-country list (https://stripe.com/global) and an account needs a legal
 * entity, tax ID and bank account in the country where it is opened
 * (https://support.stripe.com/questions/requirements-to-open-a-stripe-account-in-another-country).
 * This driver is for merchants whose entity is outside Egypt.
 */

import { PaymentStatus } from "../enums.js";
import { InvalidSignatureError, PaymentError } from "../errors.js";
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
import { PaymentMethod } from "../enums.js";
import { Gateway, asText, asTextOrNull, filtered, isRecord } from "./base.js";

export class StripeGateway extends Gateway {
  override readonly name: string = "stripe";

  // ----------------------------------------------------------------- checkout

  override async createPayment(request: PaymentRequest): Promise<PaymentResult> {
    const payload = filtered({
      mode: "payment",
      success_url: appendStatus(request.returnUrl, "success"),
      cancel_url: appendStatus(request.returnUrl, "canceled"),
      client_reference_id: request.orderReference,
      customer_email: request.customer === null ? null : request.customer.email,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: request.currencyOr(String(this.config("currency", "EGP"))).toLowerCase(),
            unit_amount: request.amountMinor,
            product_data: {
              name: request.description ?? request.orderReference,
            },
          },
        },
      ],
      metadata: Object.keys(request.metadata).length > 0 ? { ...request.metadata } : null,
    });

    const response = this.ensureSuccessful(
      await this.request("POST", `${this.baseUrl()}/v1/checkout/sessions`, {
        headers: { Authorization: `Bearer ${this.requireConfig("secret")}` },
        form: flattenForm(payload),
      }),
      "Stripe checkout session",
    );

    const data = response.jsonObject();

    return new PaymentResult({
      gateway: this.name,
      status: PaymentStatus.PENDING,
      orderReference: request.orderReference,
      reference: asTextOrNull(data.id),
      redirectUrl: asTextOrNull(data.url),
      amountMinor: request.amountMinor,
      currency: String(data.currency ?? "EGP").toUpperCase(),
      message: "Checkout session created",
      raw: data,
    });
  }

  override async createPaymentRequest(request: PaymentRequest): Promise<PaymentResult> {
    // Stripe's session URL is a payable link you can send instead of redirecting.
    return this.createPayment(request);
  }

  // ------------------------------------------------------------- refund/fetch

  override async refund(request: RefundRequest): Promise<RefundResult> {
    const payload: Record<string, unknown> = { payment_intent: request.transactionId };
    if (request.amountMinor !== null) {
      payload.amount = request.amountMinor;
    }

    const response = this.ensureSuccessful(
      await this.request("POST", `${this.baseUrl()}/v1/refunds`, {
        headers: { Authorization: `Bearer ${this.requireConfig("secret")}` },
        form: flattenForm(payload),
      }),
      "Stripe refund",
    );

    const data = response.jsonObject();

    return new RefundResult({
      gateway: this.name,
      status:
        data.status === "failed"
          ? PaymentStatus.FAILED
          : request.isPartial
            ? PaymentStatus.PARTIALLY_REFUNDED
            : PaymentStatus.REFUNDED,
      refundId: asTextOrNull(data.id),
      amountMinor:
        data.amount === null || data.amount === undefined
          ? request.amountMinor
          : Number(data.amount),
      message: asTextOrNull(data.status),
      raw: data,
    });
  }

  override async fetch(reference: string): Promise<PaymentResult> {
    const response = this.ensureSuccessful(
      await this.request("GET", `${this.baseUrl()}/v1/checkout/sessions/${pyQuote(String(reference))}`, {
        headers: { Authorization: `Bearer ${this.requireConfig("secret")}` },
      }),
      "Stripe session lookup",
    );

    const data = response.jsonObject();
    const paymentStatus = data.payment_status;

    const mapped =
      {
        paid: PaymentStatus.PAID,
        unpaid: PaymentStatus.PENDING,
        no_payment_required: PaymentStatus.PAID,
      }[String(paymentStatus ?? "")] ?? PaymentStatus.UNKNOWN;

    return new PaymentResult({
      gateway: this.name,
      status: mapped,
      orderReference: asText(data.client_reference_id),
      reference: asText(data.id) || reference,
      transactionId: asTextOrNull(data.payment_intent),
      amountMinor: Number(data.amount_total ?? 0),
      currency: String(data.currency ?? "EGP").toUpperCase(),
      raw: data,
    });
  }

  // ----------------------------------------------------------------- webhook

  override parseWebhook(
    payload: Record<string, unknown>,
    headers?: HeaderBag,
    _query?: QueryBag,
    rawBody?: string | Uint8Array,
  ): WebhookEvent {
    const header = this.header(headers, "stripe-signature") ?? "";
    const body = rawText(rawBody, payload);
    const expected = this.webhookSignature(body, header);
    const given = signatureFromHeader(header);

    if (!Signatures.equals(expected, given)) {
      throw InvalidSignatureError.forGateway(this.name);
    }

    this.assertFresh(header);

    const eventType = asText(payload.type);
    const dataBlock = isRecord(payload.data) ? payload.data : {};
    const obj = isRecord(dataBlock.object) ? dataBlock.object : {};

    const mapped =
      {
        "checkout.session.completed": PaymentStatus.PAID,
        "payment_intent.succeeded": PaymentStatus.PAID,
        "payment_intent.payment_failed": PaymentStatus.FAILED,
        "charge.refunded": PaymentStatus.REFUNDED,
        "refund.updated": PaymentStatus.REFUNDED,
        "checkout.session.expired": PaymentStatus.EXPIRED,
      }[eventType] ?? PaymentStatus.UNKNOWN;

    return new WebhookEvent({
      gateway: this.name,
      status: mapped,
      orderReference: asText(obj.client_reference_id),
      transactionId: asTextOrNull(obj.payment_intent) ?? asTextOrNull(obj.id),
      amountMinor: Number(obj.amount_total ?? obj.amount ?? 0),
      currency: String(obj.currency ?? "EGP").toUpperCase(),
      event: eventType,
      verified: true,
      raw: payload,
    });
  }

  /** Stripe signs `"{t}.{payload}"` with the endpoint secret; v1 is HMAC-SHA256 in hex. */
  webhookSignature(rawBody: string, header: string): string {
    const timestamp = timestampFromHeader(header);
    if (timestamp === null) {
      throw new PaymentError("Stripe-Signature header has no timestamp.");
    }

    return Signatures.hmacSha256Hex(
      `${timestamp}.${rawBody}`,
      this.requireConfig("webhook_secret"),
    );
  }

  // ----------------------------------------------------------------- helpers

  /** Optional replay window: only enforced when `webhook_tolerance` is configured. */
  private assertFresh(header: string): void {
    const tolerance = this.config("webhook_tolerance");
    if (tolerance === undefined || tolerance === null || tolerance === "") return;

    const timestamp = timestampFromHeader(header);
    if (timestamp === null || !/^-?\d+$/.test(timestamp)) {
      throw InvalidSignatureError.forGateway(this.name);
    }

    const age = Math.abs(Date.now() / 1000 - Number(timestamp));
    if (age > Number(tolerance)) {
      throw InvalidSignatureError.forGateway(this.name);
    }
  }

  private baseUrl(): string {
    return String(this.config("base_url", "https://api.stripe.com")).replace(/\/+$/, "");
  }

  override capabilities(): Capabilities {
    return new Capabilities({
      hostedCheckout: true,
      paymentRequest: true,
      refund: true,
      partialRefund: true,
      void: false,
      status: true,
      methods: [PaymentMethod.CARD, PaymentMethod.APPLE_PAY],
      notes: [
        "Stripe does not support businesses registered in Egypt; use this driver only with an entity in a supported country.",
        "Egyptian and international cards for an Egyptian merchant run through Paymob, Kashier, Geidea, XPay or PayTabs instead.",
      ],
    });
  }
}

/** Flatten nested data into Stripe's `a[b][0][c]=value` form fields. */
export function flattenForm(data: unknown, prefix = ""): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];

  if (Array.isArray(data)) {
    data.forEach((value, index) => {
      pairs.push(...flattenForm(value, `${prefix}[${index}]`));
    });
    return pairs;
  }

  if (isRecord(data)) {
    for (const [key, value] of Object.entries(data)) {
      const name = prefix === "" ? String(key) : `${prefix}[${key}]`;
      pairs.push(...flattenForm(value, name));
    }
    return pairs;
  }

  if (data !== null && data !== undefined) {
    if (typeof data === "boolean") {
      pairs.push([prefix, data ? "true" : "false"]);
    } else {
      pairs.push([prefix, String(data)]);
    }
  }

  return pairs;
}

function timestampFromHeader(header: string): string | null {
  for (const part of String(header).split(",")) {
    if (part.startsWith("t=")) return part.slice(2);
  }
  return null;
}

function signatureFromHeader(header: string): string | null {
  for (const part of String(header).split(",")) {
    if (part.startsWith("v1=")) return part.slice(3);
  }
  return null;
}

function appendStatus(url: string | null, status: string): string | null {
  if (url === null || url === "") return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}status=${status}`;
}

function rawText(rawBody: string | Uint8Array | undefined, payload: Record<string, unknown>): string {
  if (typeof rawBody === "string") return rawBody;
  if (rawBody instanceof Uint8Array) return new TextDecoder().decode(rawBody);
  return JSON.stringify(payload);
}
