/**
 * Data objects shared by every driver.
 *
 * Same names, same fields, same snake_case JSON keys as the PHP and Python
 * packages, so a webhook row or a log line reads the same in every port.
 *
 * TypeScript properties are camelCase (`orderReference`) the way Node code
 * expects, and `toJSON()` emits the shared snake_case keys (`order_reference`).
 * That is the same split the PHP package uses: camelCase in the language,
 * snake_case on the wire.
 */

import { PaymentMethod, PaymentStatus } from "./enums.js";
import type { PaymentMethodValue } from "./enums.js";
import { Amount, EgyptianPhone } from "./support.js";

/** Fields accepted by {@link Customer}. */
export interface CustomerInit {
  name: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string | null;
}

/** Who is paying. */
export class Customer {
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  country: string;

  constructor(init: CustomerInit) {
    this.name = init.name;
    this.email = init.email ?? null;
    this.phone = init.phone ?? null;
    this.address = init.address ?? null;
    this.city = init.city ?? null;
    this.country = init.country ?? "EG";
  }

  static make(
    name: string,
    email?: string | null,
    phone?: string | null,
    address?: string | null,
    city?: string | null,
    country = "EG",
  ): Customer {
    return new Customer({ name, email, phone, address, city, country });
  }

  get firstName(): string {
    const parts = String(this.name).split(/\s+/).filter((part) => part !== "");
    return parts[0] ?? this.name;
  }

  get lastName(): string {
    const parts = String(this.name).split(/\s+/).filter((part) => part !== "");
    return parts.length > 1 ? parts.slice(1).join(" ") : this.firstName;
  }

  normalizedPhone(): string | null {
    return EgyptianPhone.normalize(this.phone);
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      email: this.email,
      phone: this.phone,
      address: this.address,
      city: this.city,
      country: this.country,
    };
  }
}

/** Fields accepted by {@link PaymentRequest}. */
export interface PaymentRequestInit {
  /** Integer piasters. */
  amountMinor: number;
  orderReference: string;
  description?: string | null;
  customer?: Customer | null;
  method?: PaymentMethod | PaymentMethodValue;
  returnUrl?: string | null;
  webhookUrl?: string | null;
  locale?: string | null;
  metadata?: Record<string, unknown> | null;
  currency?: string | null;
  items?: Array<Record<string, unknown>> | null;
  expiresAt?: string | null;
}

/** Options accepted by {@link PaymentRequest.fromAmount}. */
export interface PaymentRequestOptions {
  description?: string | null;
  customer?: Customer | null;
  method?: PaymentMethod | PaymentMethodValue;
  returnUrl?: string | null;
  webhookUrl?: string | null;
  locale?: string | null;
  metadata?: Record<string, unknown> | null;
  currency?: string | null;
  items?: Array<Record<string, unknown>> | null;
  expiresAt?: string | null;
}

/** What the developer asks for. Amounts are piasters; build from pounds with {@link PaymentRequest.fromAmount}. */
export class PaymentRequest {
  amountMinor: number;
  orderReference: string;
  description: string | null;
  customer: Customer | null;
  method: PaymentMethod;
  returnUrl: string | null;
  webhookUrl: string | null;
  locale: string | null;
  metadata: Record<string, unknown>;
  currency: string | null;
  items: Array<Record<string, unknown>>;
  expiresAt: string | null;

  constructor(init: PaymentRequestInit) {
    this.amountMinor = Amount.assertPositive(init.amountMinor);
    this.orderReference = init.orderReference;
    this.description = init.description ?? null;
    this.customer = init.customer ?? null;
    this.method = PaymentMethod.parse(init.method ?? PaymentMethod.CARD);
    this.returnUrl = init.returnUrl ?? null;
    this.webhookUrl = init.webhookUrl ?? null;
    this.locale = init.locale ?? null;
    this.metadata = { ...(init.metadata ?? {}) };
    this.currency = init.currency ?? null;
    this.items = [...(init.items ?? [])];
    this.expiresAt = init.expiresAt ?? null;
  }

  /** Build a request from pounds: `PaymentRequest.fromAmount(250.5, "ORD-1")`. */
  static fromAmount(
    amount: number | string,
    orderReference: string,
    options: PaymentRequestOptions = {},
  ): PaymentRequest {
    return new PaymentRequest({
      amountMinor: Amount.toMinor(amount),
      orderReference,
      description: options.description,
      customer: options.customer,
      method: options.method,
      returnUrl: options.returnUrl,
      webhookUrl: options.webhookUrl,
      locale: options.locale,
      metadata: options.metadata,
      currency: options.currency,
      items: options.items,
      expiresAt: options.expiresAt,
    });
  }

  currencyOr(fallback = "EGP"): string {
    return this.currency !== null && this.currency !== "" ? this.currency : fallback;
  }

  /** The amount in pounds, for display. */
  amount(): number {
    return Amount.toMajor(this.amountMinor);
  }

  toJSON(): Record<string, unknown> {
    return {
      amount_minor: this.amountMinor,
      order_reference: this.orderReference,
      description: this.description,
      customer: this.customer === null ? null : this.customer.toJSON(),
      method: this.method.value,
      return_url: this.returnUrl,
      webhook_url: this.webhookUrl,
      locale: this.locale,
      metadata: { ...this.metadata },
      currency: this.currency,
      items: this.items.map((item) => ({ ...item })),
      expires_at: this.expiresAt,
    };
  }
}

/** Fields accepted by {@link PaymentResult}. */
export interface PaymentResultInit {
  gateway: string;
  status: PaymentStatus | string;
  orderReference: string;
  reference?: string | null;
  transactionId?: string | null;
  redirectUrl?: string | null;
  amountMinor?: number;
  currency?: string;
  message?: string | null;
  raw?: Record<string, unknown> | null;
  extra?: Record<string, unknown> | null;
}

/** What a gateway answered for a payment. */
export class PaymentResult {
  gateway: string;
  status: PaymentStatus;
  orderReference: string;
  reference: string | null;
  transactionId: string | null;
  redirectUrl: string | null;
  amountMinor: number;
  currency: string;
  message: string | null;
  raw: Record<string, unknown>;
  extra: Record<string, unknown>;

  constructor(init: PaymentResultInit) {
    this.gateway = init.gateway;
    this.status = PaymentStatus.parse(init.status);
    this.orderReference = init.orderReference;
    this.reference = init.reference ?? null;
    this.transactionId = init.transactionId ?? null;
    this.redirectUrl = init.redirectUrl ?? null;
    this.amountMinor = init.amountMinor ?? 0;
    this.currency = init.currency ?? "EGP";
    this.message = init.message ?? null;
    this.raw = { ...(init.raw ?? {}) };
    this.extra = { ...(init.extra ?? {}) };
  }

  isSuccessful(): boolean {
    return this.status.isSuccessful();
  }

  toJSON(): Record<string, unknown> {
    return {
      gateway: this.gateway,
      status: this.status.value,
      order_reference: this.orderReference,
      reference: this.reference,
      transaction_id: this.transactionId,
      redirect_url: this.redirectUrl,
      amount_minor: this.amountMinor,
      currency: this.currency,
      message: this.message,
      extra: { ...this.extra },
    };
  }
}

/** A full refund (`amountMinor` unset) or a partial one. */
export class RefundRequest {
  transactionId: string;
  amountMinor: number | null;
  reason: string | null;
  orderReference: string | null;

  constructor(init: {
    transactionId: string;
    amountMinor?: number | null;
    reason?: string | null;
    orderReference?: string | null;
  }) {
    this.transactionId = init.transactionId;
    this.amountMinor =
      init.amountMinor === undefined || init.amountMinor === null
        ? null
        : Amount.assertPositive(init.amountMinor);
    this.reason = init.reason ?? null;
    this.orderReference = init.orderReference ?? null;
  }

  static full(transactionId: string, reason?: string | null): RefundRequest {
    return new RefundRequest({ transactionId, reason });
  }

  static partial(transactionId: string, amountMinor: number, reason?: string | null): RefundRequest {
    return new RefundRequest({ transactionId, amountMinor, reason });
  }

  get isPartial(): boolean {
    return this.amountMinor !== null;
  }

  toJSON(): Record<string, unknown> {
    return {
      transaction_id: this.transactionId,
      amount_minor: this.amountMinor,
      reason: this.reason,
      order_reference: this.orderReference,
    };
  }
}

/** Fields accepted by {@link RefundResult}. */
export interface RefundResultInit {
  gateway: string;
  status: PaymentStatus | string;
  refundId?: string | null;
  amountMinor?: number | null;
  message?: string | null;
  raw?: Record<string, unknown> | null;
}

/** What a gateway answered for a refund. */
export class RefundResult {
  gateway: string;
  status: PaymentStatus;
  refundId: string | null;
  amountMinor: number | null;
  message: string | null;
  raw: Record<string, unknown>;

  constructor(init: RefundResultInit) {
    this.gateway = init.gateway;
    this.status = PaymentStatus.parse(init.status);
    this.refundId = init.refundId ?? null;
    this.amountMinor = init.amountMinor ?? null;
    this.message = init.message ?? null;
    this.raw = { ...(init.raw ?? {}) };
  }

  isSuccessful(): boolean {
    return (
      this.status === PaymentStatus.REFUNDED ||
      this.status === PaymentStatus.PARTIALLY_REFUNDED ||
      this.status === PaymentStatus.PENDING
    );
  }

  toJSON(): Record<string, unknown> {
    return {
      gateway: this.gateway,
      status: this.status.value,
      refund_id: this.refundId,
      amount_minor: this.amountMinor,
      message: this.message,
    };
  }
}

/** Cancel a transaction before it is captured. */
export class VoidRequest {
  transactionId: string;
  orderReference: string | null;

  constructor(init: { transactionId: string; orderReference?: string | null }) {
    this.transactionId = init.transactionId;
    this.orderReference = init.orderReference ?? null;
  }

  static for(transactionId: string, orderReference?: string | null): VoidRequest {
    return new VoidRequest({ transactionId, orderReference });
  }

  toJSON(): Record<string, unknown> {
    return {
      transaction_id: this.transactionId,
      order_reference: this.orderReference,
    };
  }
}

/** Fields accepted by {@link VoidResult}. */
export interface VoidResultInit {
  gateway: string;
  status: PaymentStatus | string;
  transactionId?: string | null;
  message?: string | null;
  raw?: Record<string, unknown>;
}

export class VoidResult {
  gateway: string;
  status: PaymentStatus;
  transactionId: string | null;
  message: string | null;
  raw: Record<string, unknown>;

  constructor(init: VoidResultInit) {
    this.gateway = init.gateway;
    this.status = PaymentStatus.parse(init.status);
    this.transactionId = init.transactionId ?? null;
    this.message = init.message ?? null;
    this.raw = { ...(init.raw ?? {}) };
  }

  isSuccessful(): boolean {
    return this.status === PaymentStatus.CANCELED || this.status === PaymentStatus.PENDING;
  }

  toJSON(): Record<string, unknown> {
    return {
      gateway: this.gateway,
      status: this.status.value,
      transaction_id: this.transactionId,
      message: this.message,
    };
  }
}

/** Fields accepted by {@link WebhookEvent}. */
export interface WebhookEventInit {
  gateway: string;
  status: PaymentStatus | string;
  orderReference?: string | null;
  transactionId?: string | null;
  amountMinor?: number;
  currency?: string;
  event?: string | null;
  verified?: boolean;
  message?: string | null;
  raw?: Record<string, unknown> | null;
}

/** A verified (or explicitly unverified) gateway callback. */
export class WebhookEvent {
  gateway: string;
  status: PaymentStatus;
  orderReference: string | null;
  transactionId: string | null;
  amountMinor: number;
  currency: string;
  event: string | null;
  verified: boolean;
  message: string | null;
  raw: Record<string, unknown>;

  constructor(init: WebhookEventInit) {
    this.gateway = init.gateway;
    this.status = PaymentStatus.parse(init.status);
    this.orderReference = init.orderReference ?? null;
    this.transactionId = init.transactionId ?? null;
    this.amountMinor = init.amountMinor ?? 0;
    this.currency = init.currency ?? "EGP";
    this.event = init.event ?? null;
    this.verified = init.verified ?? false;
    this.message = init.message ?? null;
    this.raw = { ...(init.raw ?? {}) };
  }

  isSuccessful(): boolean {
    return this.status.isSuccessful();
  }

  toJSON(): Record<string, unknown> {
    return {
      gateway: this.gateway,
      status: this.status.value,
      order_reference: this.orderReference,
      transaction_id: this.transactionId,
      amount_minor: this.amountMinor,
      currency: this.currency,
      event: this.event,
      verified: this.verified,
      message: this.message,
    };
  }
}

/** Fields accepted by {@link Capabilities}. */
export interface CapabilitiesInit {
  hostedCheckout?: boolean;
  paymentRequest?: boolean;
  refund?: boolean;
  partialRefund?: boolean;
  void?: boolean;
  status?: boolean;
  methods?: Array<PaymentMethod | PaymentMethodValue>;
  notes?: string[];
}

/** What one driver can actually do. Check this instead of guessing. */
export class Capabilities {
  hostedCheckout: boolean;
  paymentRequest: boolean;
  refund: boolean;
  partialRefund: boolean;
  /** Advertised for Paymob and Kashier, matching PHP and Python; calling `void()` still throws. */
  void: boolean;
  status: boolean;
  methods: PaymentMethod[];
  notes: string[];

  constructor(init: CapabilitiesInit = {}) {
    this.hostedCheckout = init.hostedCheckout ?? false;
    this.paymentRequest = init.paymentRequest ?? false;
    this.refund = init.refund ?? false;
    this.partialRefund = init.partialRefund ?? false;
    this.void = init.void ?? false;
    this.status = init.status ?? false;
    this.methods = (init.methods ?? []).map((method) => PaymentMethod.parse(method));
    this.notes = [...(init.notes ?? [])];
  }

  supports(method: PaymentMethod | PaymentMethodValue | string): boolean {
    const wanted = PaymentMethod.parse(method);
    return this.methods.some((candidate) => candidate.equals(wanted));
  }

  toJSON(): Record<string, unknown> {
    return {
      hosted_checkout: this.hostedCheckout,
      payment_request: this.paymentRequest,
      refund: this.refund,
      partial_refund: this.partialRefund,
      void: this.void,
      status: this.status,
      methods: this.methods.map((method) => method.value),
      notes: [...this.notes],
    };
  }
}
