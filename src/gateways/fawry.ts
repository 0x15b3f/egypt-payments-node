/**
 * Fawry (FawryPay): hosted charge init, reference numbers, status, refund.
 *
 * Endpoints:
 *   https://developers.fawrystaging.com/fawrypay/expressCheckout/valuHostedPayment
 *   https://documenter.getpostman.com/view/18669092/2s935uG13d (FawryPay Integration APIs)
 * Signature scheme: Fawry's official SDK https://github.com/fawry-api/fawry-go
 *
 * Fawry issues merchantCode/secureKey only after a merchant agreement, and its
 * documentation site was unreachable while this driver was written: the request
 * and callback field order below follows Fawry's official SDK and Postman
 * collection. Treat this driver as the one to smoke-test first on a real account.
 */

import { PaymentMethod, PaymentStatus } from "../enums.js";
import { InvalidSignatureError, PaymentError } from "../errors.js";
import { Amount, Signatures } from "../support.js";
import type { HeaderBag, QueryBag } from "../transport.js";
import {
  Capabilities,
  PaymentRequest,
  PaymentResult,
  RefundRequest,
  RefundResult,
  WebhookEvent,
} from "../types.js";
import { Gateway, asText, asTextOrNull, filtered } from "./base.js";

export class FawryGateway extends Gateway {
  override readonly name: string = "fawry";

  // ----------------------------------------------------------------- checkout

  override async createPayment(request: PaymentRequest): Promise<PaymentResult> {
    return this.initPayment(request);
  }

  override async createPaymentRequest(request: PaymentRequest): Promise<PaymentResult> {
    // Fawry's reference number is the payment request: the customer pays it at any outlet or wallet.
    return this.initPayment(request);
  }

  private async initPayment(request: PaymentRequest): Promise<PaymentResult> {
    const method = String(this.config("payment_method", "PAYATFAWRY"));
    const merchantCode = this.requireConfig("merchant_code");
    const amount = Amount.format(request.amountMinor);

    const signature = Signatures.sha256Hex(
      [merchantCode, request.orderReference, method, amount, this.requireConfig("secure_key")].join(
        ",",
      ),
    );

    const customer = request.customer;
    const payload = filtered({
      merchantCode,
      merchantRefNum: request.orderReference,
      customerName: customer === null ? null : customer.name,
      customerMobile: customer === null ? null : customer.normalizedPhone(),
      customerEmail: customer === null ? null : customer.email,
      customerProfileId: request.metadata.customer_profile_id,
      amount: Number(amount),
      currencyCode: request.currencyOr("EGP"),
      language: request.locale ?? String(this.config("language", "en-gb")),
      chargeItems: [
        {
          itemId: request.orderReference,
          description: request.description ?? request.orderReference,
          price: Number(amount),
          quantity: 1,
        },
      ],
      paymentMethod: method,
      description: request.description ?? request.orderReference,
      returnUrl: request.returnUrl,
      authCaptureModePayment: false,
      signature,
    });

    const response = this.ensureSuccessful(
      await this.request("POST", `${this.baseUrl()}/fawrypay-api/api/payments/init`, {
        jsonBody: payload,
      }),
      "Fawry payment init",
    );

    const data = response.jsonObject();
    const reference = data.referenceNumber ?? data.fawryRefNumber;

    if (
      (reference === null || reference === undefined) &&
      (data.paymentUrl === null || data.paymentUrl === undefined || data.paymentUrl === "")
    ) {
      throw new PaymentError(
        `Fawry did not return a referenceNumber or paymentUrl: ${JSON.stringify(data).slice(0, 200)}`,
      );
    }

    return new PaymentResult({
      gateway: this.name,
      status: PaymentStatus.PENDING,
      orderReference: request.orderReference,
      reference: asTextOrNull(reference),
      redirectUrl: asTextOrNull(data.paymentUrl),
      amountMinor: request.amountMinor,
      currency: request.currencyOr("EGP"),
      message: asText(data.statusDescription, "Payment request created"),
      raw: data,
      extra: { payment_method: method },
    });
  }

  // ------------------------------------------------------------- refund/fetch

  override async refund(request: RefundRequest): Promise<RefundResult> {
    const reference = request.orderReference ?? request.transactionId;

    const signature = Signatures.sha256Hex(
      [
        this.requireConfig("merchant_code"),
        reference,
        Amount.format(Number(request.amountMinor ?? 0)),
        request.reason ?? "",
        this.requireConfig("secure_key"),
      ].join(","),
    );

    const response = this.ensureSuccessful(
      await this.request("POST", `${this.baseUrl()}/ECommerceWeb/Fawry/payments/refund`, {
        jsonBody: {
          merchantCode: this.requireConfig("merchant_code"),
          referenceNumber: reference,
          refundAmount: request.amountMinor === null ? null : Amount.toMajor(request.amountMinor),
          reason: request.reason ?? "Refund",
          signature,
        },
      }),
      "Fawry refund",
    );

    const data = response.jsonObject();
    const ok = String(data.statusCode ?? 200) === "200";

    return new RefundResult({
      gateway: this.name,
      status: ok
        ? request.isPartial
          ? PaymentStatus.PARTIALLY_REFUNDED
          : PaymentStatus.REFUNDED
        : PaymentStatus.FAILED,
      refundId: asTextOrNull(data.fawryRefNumber),
      amountMinor: request.amountMinor,
      message: asText(data.statusDescription),
      raw: data,
    });
  }

  override async fetch(reference: string): Promise<PaymentResult> {
    const signature = Signatures.sha256Hex(
      [this.requireConfig("merchant_code"), reference, this.requireConfig("secure_key")].join(","),
    );

    const response = this.ensureSuccessful(
      await this.request("GET", `${this.baseUrl()}/ECommerceWeb/Fawry/payments/status/v2`, {
        params: {
          merchantCode: this.requireConfig("merchant_code"),
          merchantRefNumber: reference,
          signature,
        },
      }),
      "Fawry payment status",
    );

    const data = response.jsonObject();
    const status = String(data.paymentStatus ?? "").toUpperCase();

    const mapped =
      {
        PAID: PaymentStatus.PAID,
        NEW: PaymentStatus.PENDING,
        PENDING: PaymentStatus.PENDING,
        UNPAID: PaymentStatus.PENDING,
        EXPIRED: PaymentStatus.EXPIRED,
        CANCELED: PaymentStatus.CANCELED,
        CANCELLED: PaymentStatus.CANCELED,
        REFUNDED: PaymentStatus.REFUNDED,
        FAILED: PaymentStatus.FAILED,
        REJECTED: PaymentStatus.FAILED,
      }[status] ?? PaymentStatus.UNKNOWN;

    return new PaymentResult({
      gateway: this.name,
      status: mapped,
      orderReference: asText(data.merchantRefNumber, reference),
      reference: asTextOrNull(data.fawryRefNumber),
      // Fawry really spells it "paymentRefrenceNumber".
      transactionId: asTextOrNull(data.paymentRefrenceNumber),
      amountMinor: Amount.toMinor(Number(data.paymentAmount ?? 0)),
      currency: "EGP",
      message: status,
      raw: data,
    });
  }

  // ----------------------------------------------------------------- webhook

  override parseWebhook(
    payload: Record<string, unknown>,
    _headers?: HeaderBag,
    query?: QueryBag,
    _rawBody?: string | Uint8Array,
  ): WebhookEvent {
    let given: string | undefined =
      payload.messageSignature === undefined ? undefined : asText(payload.messageSignature);
    if (given === undefined) given = query?.messageSignature;

    if (!Signatures.equals(this.webhookSignature(payload), given ?? null)) {
      throw InvalidSignatureError.forGateway(this.name);
    }

    const status = String(payload.orderStatus ?? "").toUpperCase();

    const mapped =
      {
        PAID: PaymentStatus.PAID,
        NEW: PaymentStatus.PENDING,
        UNPAID: PaymentStatus.PENDING,
        EXPIRED: PaymentStatus.EXPIRED,
        CANCELED: PaymentStatus.CANCELED,
        CANCELLED: PaymentStatus.CANCELED,
        REFUNDED: PaymentStatus.REFUNDED,
      }[status] ?? PaymentStatus.FAILED;

    const amount = payload.paymentAmount ?? payload.orderAmount;

    return new WebhookEvent({
      gateway: this.name,
      status: mapped,
      orderReference: asText(payload.merchantRefNumber),
      transactionId: asTextOrNull(payload.paymentRefNumber),
      amountMinor: Amount.toMinor(Number(amount ?? 0)),
      currency: "EGP",
      event: "callback.v2",
      verified: true,
      message: status,
      raw: payload,
    });
  }

  /**
   * Fawry v2 server callback signature.
   *
   * sha256(merchantRefNumber + orderAmount + orderStatus + paymentMethod
   * + paymentRefNumber + secureKey), concatenated with no separator.
   */
  webhookSignature(payload: Record<string, unknown>): string {
    const orderAmount = Number(payload.orderAmount ?? 0);
    return Signatures.sha256Hex(
      [
        asText(payload.merchantRefNumber),
        orderAmount.toFixed(2),
        asText(payload.orderStatus),
        asText(payload.paymentMethod),
        asText(payload.paymentRefNumber),
        this.requireConfig("secure_key"),
      ].join(""),
    );
  }

  // ----------------------------------------------------------------- helpers

  private baseUrl(): string {
    const configured = this.config("base_url");
    if (typeof configured === "string" && configured !== "") {
      return configured.replace(/\/+$/, "");
    }

    return this.sandbox() ? "https://atfawry.fawrystaging.com" : "https://www.atfawry.com";
  }

  override capabilities(): Capabilities {
    return new Capabilities({
      hostedCheckout: true,
      paymentRequest: true,
      refund: true,
      partialRefund: true,
      void: false,
      status: true,
      methods: [
        PaymentMethod.CARD,
        PaymentMethod.WALLET,
        PaymentMethod.KIOSK,
        PaymentMethod.VALU,
      ],
      notes: [
        "With PAYATFAWRY the customer pays a reference number at any Fawry outlet or wallet.",
        "Fawry issues merchantCode and secureKey only after a merchant agreement.",
        "Signature field order follows the official Fawry SDK; smoke-test on a real account before production.",
      ],
    });
  }
}
