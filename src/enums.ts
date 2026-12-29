/**
 * Payment status and payment method values.
 *
 * The wire values are the same strings the PHP and Python packages use, so a
 * database row, a log line or a webhook payload means the same thing in every
 * port. `toJSON()` returns the plain string, so `JSON.stringify()` of any
 * result emits the same snake_case payload everywhere.
 */

import { PaymentError } from "./errors.js";

const STATUS_VALUES = [
  "pending",
  "authorized",
  "paid",
  "failed",
  "canceled",
  "refunded",
  "partially_refunded",
  "expired",
  "unknown",
] as const;

/** The plain string values a status can hold. */
export type PaymentStatusValue = (typeof STATUS_VALUES)[number];

/** State of a payment, as the package reports it. */
export class PaymentStatus {
  static readonly PENDING = new PaymentStatus("pending");
  static readonly AUTHORIZED = new PaymentStatus("authorized");
  static readonly PAID = new PaymentStatus("paid");
  static readonly FAILED = new PaymentStatus("failed");
  static readonly CANCELED = new PaymentStatus("canceled");
  static readonly REFUNDED = new PaymentStatus("refunded");
  static readonly PARTIALLY_REFUNDED = new PaymentStatus("partially_refunded");
  static readonly EXPIRED = new PaymentStatus("expired");
  static readonly UNKNOWN = new PaymentStatus("unknown");

  private static readonly ALL: PaymentStatus[] = [
    PaymentStatus.PENDING,
    PaymentStatus.AUTHORIZED,
    PaymentStatus.PAID,
    PaymentStatus.FAILED,
    PaymentStatus.CANCELED,
    PaymentStatus.REFUNDED,
    PaymentStatus.PARTIALLY_REFUNDED,
    PaymentStatus.EXPIRED,
    PaymentStatus.UNKNOWN,
  ];

  private constructor(readonly value: PaymentStatusValue) {}

  /** Every status, in the order the PHP and Python packages declare them. */
  static values(): PaymentStatus[] {
    return [...PaymentStatus.ALL];
  }

  /** The status with this exact value, or `undefined`. */
  static of(value: string): PaymentStatus | undefined {
    return PaymentStatus.ALL.find((status) => status.value === value);
  }

  /**
   * Build a status from a gateway string, falling back to `fallback`.
   *
   * Unknown values become `UNKNOWN` instead of throwing, which is what a
   * webhook handler wants: a new gateway status must not crash the endpoint.
   */
  static parse(value: unknown, fallback: PaymentStatus = PaymentStatus.UNKNOWN): PaymentStatus {
    if (value instanceof PaymentStatus) return value;
    const text = String(value ?? "")
      .trim()
      .toLowerCase();
    return PaymentStatus.of(text) ?? fallback;
  }

  /** True when money moved: paid or authorized. */
  isSuccessful(): boolean {
    return this === PaymentStatus.PAID || this === PaymentStatus.AUTHORIZED;
  }

  /** True when the status will not change again. */
  isFinal(): boolean {
    return (
      this === PaymentStatus.PAID ||
      this === PaymentStatus.FAILED ||
      this === PaymentStatus.CANCELED ||
      this === PaymentStatus.REFUNDED ||
      this === PaymentStatus.PARTIALLY_REFUNDED ||
      this === PaymentStatus.EXPIRED
    );
  }

  equals(other: PaymentStatus | PaymentStatusValue | string): boolean {
    return this.value === (other instanceof PaymentStatus ? other.value : String(other));
  }

  toString(): string {
    return this.value;
  }

  toJSON(): string {
    return this.value;
  }
}

const METHOD_VALUES = [
  "card",
  "wallet",
  "instapay",
  "kiosk",
  "bnpl",
  "valu",
  "aman",
  "bank_installments",
  "apple_pay",
] as const;

/** The plain string values a payment method can hold. */
export type PaymentMethodValue = (typeof METHOD_VALUES)[number];

/** How the customer pays. */
export class PaymentMethod {
  static readonly CARD = new PaymentMethod("card");
  static readonly WALLET = new PaymentMethod("wallet");
  static readonly INSTAPAY = new PaymentMethod("instapay");
  static readonly KIOSK = new PaymentMethod("kiosk");
  static readonly BNPL = new PaymentMethod("bnpl");
  static readonly VALU = new PaymentMethod("valu");
  static readonly AMAN = new PaymentMethod("aman");
  static readonly BANK_INSTALLMENTS = new PaymentMethod("bank_installments");
  static readonly APPLE_PAY = new PaymentMethod("apple_pay");

  private static readonly ALL: PaymentMethod[] = [
    PaymentMethod.CARD,
    PaymentMethod.WALLET,
    PaymentMethod.INSTAPAY,
    PaymentMethod.KIOSK,
    PaymentMethod.BNPL,
    PaymentMethod.VALU,
    PaymentMethod.AMAN,
    PaymentMethod.BANK_INSTALLMENTS,
    PaymentMethod.APPLE_PAY,
  ];

  private constructor(readonly value: PaymentMethodValue) {}

  static values(): PaymentMethod[] {
    return [...PaymentMethod.ALL];
  }

  static of(value: string): PaymentMethod | undefined {
    const wanted = String(value ?? "")
      .trim()
      .toLowerCase();
    return PaymentMethod.ALL.find((method) => method.value === wanted);
  }

  /** Build a method from its wire value; an unknown one is a config mistake, not a gateway answer. */
  static parse(value: PaymentMethod | string): PaymentMethod {
    if (value instanceof PaymentMethod) return value;
    const method = PaymentMethod.of(value);
    if (method === undefined) {
      throw new PaymentError(
        `Unknown payment method '${String(value)}'. Available: ${METHOD_VALUES.join(", ")}.`,
      );
    }
    return method;
  }

  equals(other: PaymentMethod | PaymentMethodValue | string): boolean {
    return this.value === (other instanceof PaymentMethod ? other.value : String(other));
  }

  toString(): string {
    return this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
