/**
 * Paymob (Accept): Intention API + Unified Checkout.
 *
 * Docs:
 *   https://developers.paymob.com/paymob-docs/intention-apis/create-intention.md
 *   https://developers.paymob.com/paymob-docs/checkout-experiences/unified-checkout-redirection.md
 *   https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac/hmac-transaction-callback
 */

import { toBool } from "../config.js";
import { PaymentMethod, PaymentStatus } from "../enums.js";
import { InvalidSignatureError, PaymentError } from "../errors.js";
import { Signatures, phpStr, pyQuotePlus } from "../support.js";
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
import {
  Gateway,
  asRecord,
  asText,
  asTextOrNull,
  coalesce,
  dig,
  filtered,
  isRecord,
} from "./base.js";

export class PaymobGateway extends Gateway {
  override readonly name: string = "paymob";

  /** Field order is fixed by Paymob's HMAC documentation. */
  static readonly HMAC_FIELDS = [
    "amount_cents",
    "created_at",
    "currency",
    "error_occured",
    "has_parent_transaction",
    "obj.id",
    "integration_id",
    "is_3d_secure",
    "is_auth",
    "is_capture",
    "is_refunded",
    "is_standalone_payment",
    "is_voided",
    "order.id",
    "owner",
    "pending",
    "source_data.pan",
    "source_data.sub_type",
    "source_data.type",
    "success",
  ] as const;

  // ----------------------------------------------------------------- checkout

  override async createPayment(request: PaymentRequest): Promise<PaymentResult> {
    return this.intention(request);
  }

  override async createPaymentRequest(request: PaymentRequest): Promise<PaymentResult> {
    // The intention's Unified Checkout URL is the payment link: send it to the customer.
    return this.intention(request);
  }

  private async intention(request: PaymentRequest): Promise<PaymentResult> {
    const customer = request.customer;

    const billing = filtered({
      first_name: customer === null ? null : customer.firstName,
      last_name: customer === null ? null : customer.lastName,
      email: customer === null ? null : customer.email,
      phone_number: customer === null ? null : customer.normalizedPhone(),
      country: coalesce(customer === null ? null : customer.country, "EG"),
      city: coalesce(customer === null ? null : customer.city, "NA"),
      street: coalesce(customer === null ? null : customer.address, "NA"),
      building: "NA",
      floor: "NA",
      apartment: "NA",
      state: "NA",
      postal_code: "NA",
    });

    const payload = filtered({
      amount: request.amountMinor,
      currency: request.currencyOr(String(this.config("currency", "EGP"))),
      payment_methods: this.integrationIds(request.method),
      items: [
        {
          name: request.description ?? request.orderReference,
          amount: request.amountMinor,
          quantity: 1,
        },
      ],
      billing_data: billing,
      customer: filtered({
        first_name: customer === null ? null : customer.firstName,
        last_name: customer === null ? null : customer.lastName,
        email: customer === null ? null : customer.email,
      }),
      special_reference: request.orderReference,
      notification_url: request.webhookUrl,
      redirection_url: request.returnUrl,
      extras: Object.keys(request.metadata).length > 0 ? { ...request.metadata } : null,
    });

    const response = this.ensureSuccessful(
      await this.request("POST", `${this.baseUrl()}/v1/intention/`, {
        headers: { Authorization: `Token ${this.requireConfig("secret_key")}` },
        jsonBody: payload,
      }),
      "Paymob intention",
    );

    const data = response.jsonObject();
    const clientSecret = data.client_secret;
    if (clientSecret === null || clientSecret === undefined) {
      throw new PaymentError("Paymob did not return a client_secret for the intention.");
    }

    const checkoutUrl = String(
      this.config("checkout_url", "https://eg.checkout.paymob.com"),
    ).replace(/\/+$/, "");
    const redirect =
      `${checkoutUrl}/?publicKey=${pyQuotePlus(this.requireConfig("public_key"))}` +
      `&clientSecret=${pyQuotePlus(String(clientSecret))}`;

    return new PaymentResult({
      gateway: this.name,
      status: PaymentStatus.PENDING,
      orderReference: request.orderReference,
      reference: asTextOrNull(data.id),
      transactionId: null,
      redirectUrl: redirect,
      amountMinor: request.amountMinor,
      currency: String(payload.currency ?? "EGP"),
      message: "Intention created",
      raw: data,
    });
  }

  // ------------------------------------------------------------- refund/fetch

  override async refund(request: RefundRequest): Promise<RefundResult> {
    const body: Record<string, unknown> = { transaction_id: request.transactionId };
    if (request.amountMinor !== null) {
      body.amount_cents = String(request.amountMinor);
    }

    const response = this.ensureSuccessful(
      await this.request("POST", `${this.baseUrl()}/api/acceptance/void_refund/refund`, {
        headers: { Authorization: `Token ${this.requireConfig("secret_key")}` },
        jsonBody: body,
      }),
      "Paymob refund",
    );

    const data = response.jsonObject();
    const nested = asRecord(data.data);

    return new RefundResult({
      gateway: this.name,
      status: request.isPartial ? PaymentStatus.PARTIALLY_REFUNDED : PaymentStatus.REFUNDED,
      refundId: asTextOrNull(data.id),
      amountMinor:
        data.amount_cents === null || data.amount_cents === undefined
          ? request.amountMinor
          : Number(data.amount_cents),
      message: nested.message ? String(nested.message) : "Refund submitted",
      raw: data,
    });
  }

  // Voids sit next to refunds on the same endpoint family: same token, same
  // transaction id, no amount (a void cancels the whole authorization).
  override async void(request: VoidRequest): Promise<VoidResult> {
    const response = this.ensureSuccessful(
      await this.request("POST", `${this.baseUrl()}/api/acceptance/void_refund/void`, {
        headers: { Authorization: `Token ${this.requireConfig("secret_key")}` },
        jsonBody: { transaction_id: request.transactionId },
      }),
      "Paymob void",
    );

    const data = response.jsonObject();
    const nested = asRecord(data.data);
    const voided = toBool(data.is_voided ?? false);
    const declined = !voided && "success" in data && !toBool(data.success ?? false);

    return new VoidResult({
      gateway: this.name,
      status: declined ? PaymentStatus.FAILED : PaymentStatus.CANCELED,
      transactionId: request.transactionId,
      message: nested.message ? String(nested.message) : "Transaction voided",
      raw: data,
    });
  }

  override async fetch(reference: string): Promise<PaymentResult> {
    const response = this.ensureSuccessful(
      await this.request(
        "GET",
        `${this.baseUrl()}/api/acceptance/transactions/${pyQuotePlus(reference)}`,
        { headers: { Authorization: `Token ${this.requireConfig("secret_key")}` } },
      ),
      "Paymob transaction inquiry",
    );

    const data = response.jsonObject();

    return new PaymentResult({
      gateway: this.name,
      status: this.mapStatus(data),
      orderReference: asText(dig(data, "order.merchant_order_id", dig(data, "order.id", ""))),
      reference: asText(data.id) || reference,
      transactionId: asTextOrNull(data.id),
      amountMinor: Number(data.amount_cents ?? 0),
      currency: String(data.currency ?? "EGP"),
      message: asTextOrNull(dig(data, "data.message")),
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
    let given: string | undefined = query?.hmac;
    if (given === undefined) given = payload.hmac === undefined ? undefined : asText(payload.hmac);
    if (given === undefined) given = this.header(headers, "hmac");

    if (!Signatures.equals(this.webhookSignature(payload), given ?? null)) {
      throw InvalidSignatureError.forGateway(this.name);
    }

    const obj = isRecord(payload.obj) ? payload.obj : payload;

    return new WebhookEvent({
      gateway: this.name,
      status: this.mapStatus(obj),
      orderReference: asText(dig(obj, "order.merchant_order_id", dig(obj, "order.id", ""))),
      transactionId: asTextOrNull(obj.id),
      amountMinor: Number(obj.amount_cents ?? 0),
      currency: String(obj.currency ?? "EGP"),
      event: typeof payload.type === "string" ? payload.type : "TRANSACTION",
      verified: true,
      message: asTextOrNull(dig(obj, "data.message")),
      raw: payload,
    });
  }

  /** HMAC-SHA512 hex over the exact string Paymob documents. */
  webhookSignature(payload: Record<string, unknown>): string {
    return Signatures.hmacSha512Hex(this.hmacPayload(payload), this.requireConfig("hmac_secret"));
  }

  /** The concatenated values Paymob lists, in their fixed order. */
  hmacPayload(payload: Record<string, unknown>): string {
    const hasObj = isRecord(payload.obj);
    const obj = hasObj ? (payload.obj as Record<string, unknown>) : payload;

    const values: string[] = [];
    for (const field of PaymobGateway.HMAC_FIELDS) {
      let lookup: string = field;
      // POST callbacks nest everything under "obj"; GET responses do not.
      if (field === "obj.id") {
        lookup = hasObj ? "id" : "obj.id";
      } else if (hasObj && field.startsWith("obj.")) {
        lookup = field.slice(4);
      }
      values.push(hmacValue(obj, lookup));
    }

    return values.join("");
  }

  // ----------------------------------------------------------------- helpers

  private integrationIds(method: PaymentMethod): number[] {
    const ids = this.config<Record<string, unknown>>("integration_ids") ?? {};
    const key = method.value;

    if (isRecord(ids) && truthy(ids[key])) return [Number(ids[key])];
    if (isRecord(ids) && truthy(ids.card)) return [Number(ids.card)];

    throw new PaymentError(`No Paymob integration ID configured for ${method.value}.`);
  }

  private mapStatus(data: Record<string, unknown>): PaymentStatus {
    if (toBool(data.is_voided ?? false)) return PaymentStatus.CANCELED;

    if (toBool(data.is_refunded ?? false)) {
      const refunded = Number(data.refunded_amount_cents ?? 0);
      const total = Number(data.amount_cents ?? 0);
      return refunded > 0 && total > 0 && refunded < total
        ? PaymentStatus.PARTIALLY_REFUNDED
        : PaymentStatus.REFUNDED;
    }

    if (toBool(data.pending ?? false)) return PaymentStatus.PENDING;
    if (toBool(data.success ?? false)) return PaymentStatus.PAID;
    if ("success" in data) return PaymentStatus.FAILED;

    return PaymentStatus.UNKNOWN;
  }

  private baseUrl(): string {
    return String(this.config("base_url", "https://accept.paymob.com")).replace(/\/+$/, "");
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
        PaymentMethod.BNPL,
        PaymentMethod.KIOSK,
      ],
      notes: [
        "Payment requests use the intention Unified Checkout URL, which can be sent to the customer.",
        "Available methods depend on which integration IDs your Paymob account has enabled.",
      ],
    });
  }
}

function hmacValue(data: Record<string, unknown>, field: string): string {
  const value = dig(data, field);
  if (typeof value === "boolean") return value ? "true" : "false";
  return value === null || value === undefined ? "" : phpStr(value);
}

function truthy(value: unknown): boolean {
  return value !== null && value !== undefined && value !== "" && value !== 0 && value !== false;
}
