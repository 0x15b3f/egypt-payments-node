/**
 * Shared gateway behaviour: config access, HTTP helpers, honest defaults.
 *
 * Every driver exposes the same five operations. A gateway that cannot do one
 * of them rejects with {@link UnsupportedOperationError} instead of pretending
 * it worked, and {@link Gateway.capabilities} says so up front.
 */

import type { GatewayConfig } from "../config.js";
import { toBool } from "../config.js";
import {
  GatewayRequestError,
  PaymentError,
  UnsupportedOperationError,
} from "../errors.js";
import { phpStr } from "../support.js";
import { FetchTransport, HttpResponse } from "../transport.js";
import type { HeaderBag, HttpRequest, Transport } from "../transport.js";
import type {
  Capabilities,
  PaymentRequest,
  PaymentResult,
  RefundRequest,
  RefundResult,
  WebhookEvent,
} from "../types.js";

/** Options for {@link Gateway.request}. */
export interface RequestOptions {
  headers?: Record<string, string>;
  params?: Record<string, unknown>;
  jsonBody?: unknown;
  form?: Array<[string, string]>;
}

/** Every gateway exposes the same five operations. */
export abstract class Gateway {
  /** The driver name: `paymob`, `kashier`, `fawry`, `geidea`, `stripe`, `fake`. */
  abstract readonly name: string;

  readonly transport: Transport;
  protected readonly settings: GatewayConfig;

  constructor(config: GatewayConfig = {}, transport?: Transport) {
    this.settings = { ...config };
    this.transport = transport ?? new FetchTransport();
  }

  // ------------------------------------------------------------------ config

  /** Dotted read from this gateway's config block; `undefined` means unset. */
  protected config<T = unknown>(key: string, fallback?: T): T | undefined {
    let node: unknown = this.settings;
    for (const part of key.split(".")) {
      if (typeof node !== "object" || node === null || !(part in (node as object))) {
        return fallback;
      }
      node = (node as Record<string, unknown>)[part];
    }
    return (node === null || node === undefined ? fallback : (node as T));
  }

  /** Read a required setting, naming the exact key when it is missing. */
  protected requireConfig(key: string): string {
    const value = this.config(key);
    if (value === undefined || value === null || value === "") {
      throw new PaymentError(
        `Missing ${this.name}.${key} in the egypt-payments config ` +
          "(or the matching environment variable).",
      );
    }
    return String(value);
  }

  protected sandbox(): boolean {
    return toBool(this.config("sandbox", true), true);
  }

  /** Case-insensitive header lookup: gateways and frameworks disagree on case. */
  protected header(headers: HeaderBag | undefined, name: string): string | undefined {
    if (headers === undefined || headers === null) return undefined;
    const wanted = name.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() !== wanted) continue;
      if (Array.isArray(value)) return value[0];
      return value;
    }
    return undefined;
  }

  // -------------------------------------------------------------------- http

  protected async request(
    method: string,
    url: string,
    options: RequestOptions = {},
  ): Promise<HttpResponse> {
    const request: HttpRequest = {
      method,
      url,
      headers: { ...(options.headers ?? {}) },
      params: options.params,
      jsonBody: options.jsonBody,
      form: options.form,
      timeout: Number(this.config("http_timeout", 30) ?? 30),
      connectTimeout: Number(this.config("http_connect_timeout", 10) ?? 10),
    };
    return this.transport.send(request);
  }

  protected ensureSuccessful(response: HttpResponse, context: string): HttpResponse {
    if (response.ok) return response;
    throw new GatewayRequestError(
      `${context} request failed with HTTP ${response.status}: ${response.text.slice(0, 300)}`,
      response.status,
      response.jsonObject(),
    );
  }

  // -------------------------------------------------------------- operations

  /** Hosted checkout: returns a URL to redirect the customer to. */
  async createPayment(_request: PaymentRequest): Promise<PaymentResult> {
    throw UnsupportedOperationError.forGateway(this.name, "hosted checkout");
  }

  /** A payment request/link you send to the customer (WhatsApp, SMS, email). */
  async createPaymentRequest(_request: PaymentRequest): Promise<PaymentResult> {
    throw UnsupportedOperationError.forGateway(this.name, "payment requests");
  }

  /** Refund all or part of a paid transaction. */
  async refund(_request: RefundRequest): Promise<RefundResult> {
    throw UnsupportedOperationError.forGateway(this.name, "refunds");
  }

  /** Ask the gateway for the current state of a payment. */
  async fetch(_reference: string): Promise<PaymentResult> {
    throw UnsupportedOperationError.forGateway(this.name, "payment lookups");
  }

  /**
   * Cancel an authorized transaction before capture, where the gateway allows it.
   *
   * Advertised in `capabilities()` for Paymob and Kashier but not implemented in
   * any port yet: it throws, exactly like the PHP and Python packages.
   */
  async void(_payload?: Record<string, unknown>): Promise<void> {
    throw UnsupportedOperationError.forGateway(this.name, "voids");
  }

  /** Verify the signature and turn the gateway payload into a {@link WebhookEvent}. */
  parseWebhook(
    _payload: Record<string, unknown>,
    _headers?: HeaderBag,
    _query?: Record<string, string | undefined>,
    _rawBody?: string | Uint8Array,
  ): WebhookEvent {
    throw UnsupportedOperationError.forGateway(this.name, "webhooks");
  }

  /** What this driver can do, so the app can check instead of guessing. */
  abstract capabilities(): Capabilities;
}

/** Drop `undefined`, `null`, empty strings, empty arrays and empty objects. */
export function filtered(pairs: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(pairs)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string" && value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (
      typeof value === "object" &&
      !Array.isArray(value) &&
      value !== null &&
      Object.keys(value as Record<string, unknown>).length === 0
    ) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

/** Dotted lookup inside a decoded gateway payload. */
export function dig(
  data: Record<string, unknown> | undefined | null,
  path: string,
  fallback: unknown = undefined,
): unknown {
  let node: unknown = data;
  for (const part of path.split(".")) {
    if (typeof node !== "object" || node === null || !(part in (node as object))) {
      return fallback;
    }
    node = (node as Record<string, unknown>)[part];
  }
  return node === undefined ? fallback : node;
}

/** A payload value as text, the way the other ports read it. */
export function asText(value: unknown, fallback = ""): string {
  return value === null || value === undefined ? fallback : phpStr(value);
}

/** A payload value as text, or null when it was absent or empty. */
export function asTextOrNull(value: unknown): string | null {
  const text = asText(value);
  return text === "" ? null : text;
}

/** PHP's `??`: only null/undefined fall through, an empty string stays empty. */
export function coalesce<T>(value: T | null | undefined, fallback: T): T {
  return value === null || value === undefined ? fallback : value;
}

/** True for a plain JSON object (not null, not an array). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a decoded body as a record, or an empty one. */
export function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}
