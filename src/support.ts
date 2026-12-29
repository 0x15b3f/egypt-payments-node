/**
 * Money, phone numbers, signatures and the small string helpers the drivers share.
 *
 * Egyptian gateways disagree on how money travels: Paymob and Stripe want minor
 * units (piasters), Kashier and Geidea want a decimal string. Everything inside
 * this package is an integer number of piasters; pounds only exist at the edge.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { PaymentError } from "./errors.js";

/** Anything a caller may hand in as pounds. */
export type AmountInput = number | string | bigint;

const DECIMAL_PATTERN = /^([+-])?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

/**
 * Conversions between pounds (the boundary) and piasters (inside).
 *
 * JavaScript numbers are binary floats, so the conversion goes through the
 * shortest decimal spelling of the number and integer arithmetic from there.
 * That reproduces PHP's `round()` and Python's `Decimal(..., ROUND_HALF_UP)`:
 * `toMinor(0.125) === 13`, not the banker's-rounding 12.
 */
export class Amount {
  /** Pounds to piasters: `toMinor(250.5) === 25050`. */
  static toMinor(amount: AmountInput): number {
    const piasters = Amount._piasters(amount);
    if (
      piasters > BigInt(Number.MAX_SAFE_INTEGER) ||
      piasters < BigInt(Number.MIN_SAFE_INTEGER)
    ) {
      throw new PaymentError(`Amount is too large to be a number of piasters: ${String(amount)}.`);
    }
    return Number(piasters);
  }

  /** Piasters to pounds: `toMajor(25050) === 250.5`. */
  static toMajor(minor: number): number {
    Amount.assertInteger(minor);
    return minor / 100;
  }

  /** Two-decimal string for gateways that want one: `format(25050) === "250.50"`. */
  static format(minor: number): string {
    Amount.assertInteger(minor);
    const sign = minor < 0 ? "-" : "";
    const absolute = Math.abs(minor);
    const pounds = Math.floor(absolute / 100);
    const piasters = absolute % 100;
    return `${sign}${pounds}.${String(piasters).padStart(2, "0")}`;
  }

  /** Return `minor` or throw when it is zero, negative or not a whole number of piasters. */
  static assertPositive(minor: number): number {
    Amount.assertInteger(minor);
    if (minor <= 0) {
      throw new PaymentError(`Amount must be a positive number of piasters, got ${minor}.`);
    }
    return minor;
  }

  /** Throw unless `minor` is a whole number of piasters. */
  static assertInteger(minor: number): number {
    if (typeof minor !== "number" || !Number.isFinite(minor) || !Number.isInteger(minor)) {
      throw new PaymentError(
        `Amount must be a whole number of piasters, got ${String(minor)}.`,
      );
    }
    return minor;
  }

  private static _piasters(amount: AmountInput): bigint {
    if (typeof amount === "bigint") return amount * 100n;
    if (typeof amount === "boolean") {
      throw new PaymentError(`Amount must be a number, got ${String(amount)}.`);
    }
    if (typeof amount === "number" && !Number.isFinite(amount)) {
      throw new PaymentError(`Amount must be a number, got ${String(amount)}.`);
    }

    const text = typeof amount === "number" ? String(amount) : String(amount).trim();
    const match = DECIMAL_PATTERN.exec(text);
    if (match === null || (match[2] === "" && (match[3] ?? "") === "")) {
      throw new PaymentError(`Amount must be a number, got '${text}'.`);
    }

    const sign = match[1] === "-" ? -1n : 1n;
    const whole = match[2] ?? "";
    const fraction = match[3] ?? "";
    const exponent = match[4] === undefined ? 0 : Number.parseInt(match[4], 10);
    const digits = `${whole}${fraction}`;
    const unscaled = BigInt(digits === "" ? "0" : digits);

    // value = unscaled / 10^scale; piasters = value * 100
    const scale = fraction.length - exponent;
    let piasters: bigint;
    if (scale <= 0) {
      piasters = unscaled * 100n * 10n ** BigInt(-scale);
    } else {
      piasters = Amount._divideHalfAwayFromZero(unscaled * 100n, 10n ** BigInt(scale));
    }
    return sign * piasters;
  }

  /** Integer division that rounds a tie away from zero, the way PHP's round() does. */
  private static _divideHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
    const negative = numerator < 0n;
    const absolute = negative ? -numerator : numerator;
    let quotient = absolute / denominator;
    const remainder = absolute % denominator;
    if (remainder * 2n >= denominator) quotient += 1n;
    return negative ? -quotient : quotient;
  }
}

/** Normalises and validates Egyptian mobile numbers. */
export class EgyptianPhone {
  private static readonly VALID = /^\+201[0125]\d{8}$/;

  /**
   * Return `+201xxxxxxxxx` for any way an Egyptian writes their mobile.
   *
   * Accepts `01012345678`, `1012345678`, `201012345678`, `+201012345678`,
   * `00201012345678` and spaced or dashed variants.
   */
  static normalize(phone: string | null | undefined): string | null {
    if (phone === null || phone === undefined) return null;

    let digits = String(phone).replace(/\D+/g, "");
    if (digits === "") return null;

    if (digits.startsWith("0020")) {
      digits = digits.slice(4);
    } else if (digits.startsWith("20") && digits.length === 12) {
      digits = digits.slice(2);
    }

    digits = digits.replace(/^0+/, "");
    return `+20${digits}`;
  }

  /** True for a mobile number on a live Egyptian prefix (010, 011, 012, 015). */
  static isValid(phone: string | null | undefined): boolean {
    const normalized = EgyptianPhone.normalize(phone);
    return normalized !== null && EgyptianPhone.VALID.test(normalized);
  }
}

/** Signature primitives, shared by every driver. */
export class Signatures {
  static hmacSha256Hex(data: string, key: string): string {
    return createHmac("sha256", key).update(data, "utf8").digest("hex");
  }

  static hmacSha256Base64(data: string, key: string): string {
    return createHmac("sha256", key).update(data, "utf8").digest("base64");
  }

  static hmacSha512Hex(data: string, key: string): string {
    return createHmac("sha512", key).update(data, "utf8").digest("hex");
  }

  static sha256Hex(data: string): string {
    return createHash("sha256").update(data, "utf8").digest("hex");
  }

  /** Constant-time, case-insensitive comparison of two hex signatures. */
  static equals(known: string | null | undefined, given: string | null | undefined): boolean {
    if (known === null || known === undefined || given === null || given === undefined) {
      return false;
    }
    if (String(known) === "" || String(given) === "") return false;

    const expected = Buffer.from(String(known).toLowerCase(), "utf8");
    const actual = Buffer.from(String(given).toLowerCase(), "utf8");
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(expected, actual);
  }

  static equalsAny(
    candidates: Iterable<string | null | undefined>,
    given: string | null | undefined,
  ): boolean {
    for (const candidate of candidates) {
      if (Signatures.equals(candidate, given)) return true;
    }
    return false;
  }
}

/**
 * Cast the way PHP casts to string, for signature strings built from mixed values.
 *
 * PHP prints booleans as `true`/`false`, whole floats without `.0`, and null as
 * an empty string. Gateway signature strings depend on those exact spellings,
 * so the port reproduces them.
 */
export function phpStr(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    return Number.isInteger(value) ? String(value) : String(value);
  }
  return String(value);
}

/**
 * Python's `urllib.parse.quote(value, safe=...)`, which the PHP package's
 * signature strings were ported from.
 *
 * `encodeURIComponent` leaves `!'()*` unescaped; Python escapes them, and a
 * signature computed over a different string is a rejected signature.
 */
export function pyQuote(value: string, safe = ""): string {
  const always = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-~";
  const keep = new Set([...always, ...safe]);
  let out = "";
  for (const byte of new TextEncoder().encode(String(value))) {
    const character = String.fromCharCode(byte);
    if (byte < 0x80 && keep.has(character)) {
      out += character;
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return out;
}

/** Python's `urllib.parse.quote_plus`: like {@link pyQuote} but a space becomes `+`. */
export function pyQuotePlus(value: string, safe = ""): string {
  return pyQuote(value, safe).replace(/%20/g, "+");
}
