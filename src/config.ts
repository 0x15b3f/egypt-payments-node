/**
 * Configuration: explicit config first, environment variables as the fallback.
 *
 * The env var names are the same as the Laravel and Python packages, so one
 * `.env` works for every port: `EGYPT_PAYMENTS_GATEWAY`, `PAYMOB_SECRET_KEY`,
 * and so on. Config keys are snake_case for the same reason: one config object
 * means the same thing in every port.
 */

import { PaymentError } from "./errors.js";

export const DEFAULT_GATEWAY = "paymob";
export const DEFAULT_CURRENCY = "EGP";
export const DEFAULT_TIMEOUT = 30;
export const DEFAULT_CONNECT_TIMEOUT = 10;

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off", ""]);

/** Environment variables, as `process.env` provides them. */
export type Env = Record<string, string | undefined>;

/** One gateway's config block. Keys are snake_case, identical to the other ports. */
export interface GatewayConfig {
  [key: string]: unknown;
  // Paymob
  secret_key?: string;
  public_key?: string;
  api_key?: string;
  hmac_secret?: string;
  integration_ids?: Record<string, number | string | null | undefined>;
  checkout_url?: string;
  // Kashier
  merchant_id?: string;
  // Fawry
  merchant_code?: string;
  secure_key?: string;
  language?: string;
  payment_method?: string;
  // Geidea
  api_password?: string;
  region?: string;
  hpp_url?: string;
  callback_url?: string;
  return_url?: string;
  // Stripe
  secret?: string;
  webhook_secret?: string;
  webhook_tolerance?: number;
  // Shared
  base_url?: string;
  currency?: string;
  sandbox?: boolean | string;
  display?: string;
  http_timeout?: number;
  http_connect_timeout?: number;
}

/** HTTP settings shared by every driver. */
export interface HttpConfig {
  timeout: number;
  connect_timeout: number;
}

/** The config object you pass to the client. */
export interface EgyptPaymentsConfig {
  [key: string]: unknown;
  default?: string;
  currency?: string;
  http?: Partial<HttpConfig>;
  gateways?: Record<string, GatewayConfig>;
}

/** Config after defaults, environment and your own values are merged. */
export interface ResolvedConfig {
  default: string;
  currency: string;
  http: HttpConfig;
  gateways: Record<string, GatewayConfig>;
}

const RESERVED_KEYS = new Set(["default", "currency", "http", "gateways"]);

/** Read a config value the way PHP's `env()` does: "true"/"1" are true. */
export function toBool(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (value === null || value === undefined) return fallback;
  const text = String(value).trim().toLowerCase();
  if (TRUE_VALUES.has(text)) return true;
  if (FALSE_VALUES.has(text)) return false;
  return fallback;
}

/** The same defaults `config/egypt-payments.php` ships, read from the environment. */
export function defaultConfig(env: Env = process.env): ResolvedConfig {
  const get = (key: string): string | undefined => {
    const value = env[key];
    return value === undefined ? undefined : value;
  };

  const optionalInt = (value: string | undefined): number | null => {
    if (value === undefined || value === "") return null;
    const parsed = Number.parseInt(value, 10);
    return Number.isNaN(parsed) ? null : parsed;
  };

  return {
    default: get("EGYPT_PAYMENTS_GATEWAY") ?? DEFAULT_GATEWAY,
    currency: get("EGYPT_PAYMENTS_CURRENCY") ?? DEFAULT_CURRENCY,
    http: {
      timeout: optionalInt(get("EGYPT_PAYMENTS_TIMEOUT")) || DEFAULT_TIMEOUT,
      connect_timeout:
        optionalInt(get("EGYPT_PAYMENTS_CONNECT_TIMEOUT")) || DEFAULT_CONNECT_TIMEOUT,
    },
    gateways: {
      paymob: {
        secret_key: get("PAYMOB_SECRET_KEY"),
        public_key: get("PAYMOB_PUBLIC_KEY"),
        api_key: get("PAYMOB_API_KEY"),
        hmac_secret: get("PAYMOB_HMAC_SECRET"),
        integration_ids: {
          card: optionalInt(get("PAYMOB_INTEGRATION_ID_CARD")),
          wallet: optionalInt(get("PAYMOB_INTEGRATION_ID_WALLET")),
          bnpl: optionalInt(get("PAYMOB_INTEGRATION_ID_BNPL")),
          kiosk: optionalInt(get("PAYMOB_INTEGRATION_ID_KIOSK")),
        },
        base_url: get("PAYMOB_BASE_URL") ?? "https://accept.paymob.com",
        checkout_url: get("PAYMOB_CHECKOUT_URL") ?? "https://eg.checkout.paymob.com",
      },
      fawry: {
        merchant_code: get("FAWRY_MERCHANT_CODE"),
        secure_key: get("FAWRY_SECURE_KEY"),
        sandbox: toBool(get("FAWRY_SANDBOX") ?? true, true),
        base_url: get("FAWRY_BASE_URL"),
        language: get("FAWRY_LANGUAGE") ?? "en-gb",
        payment_method: get("FAWRY_PAYMENT_METHOD") ?? "PAYATFAWRY",
      },
      kashier: {
        merchant_id: get("KASHIER_MERCHANT_ID"),
        api_key: get("KASHIER_API_KEY"),
        secret_key: get("KASHIER_SECRET_KEY"),
        sandbox: toBool(get("KASHIER_SANDBOX") ?? true, true),
        display: get("KASHIER_DISPLAY") ?? "en",
      },
      geidea: {
        public_key: get("GEIDEA_PUBLIC_KEY"),
        api_password: get("GEIDEA_API_PASSWORD"),
        region: get("GEIDEA_REGION") ?? "egypt",
        base_url: get("GEIDEA_BASE_URL"),
        hpp_url: get("GEIDEA_HPP_URL"),
        callback_url: get("GEIDEA_CALLBACK_URL"),
        return_url: get("GEIDEA_RETURN_URL"),
        language: get("GEIDEA_LANGUAGE") ?? "en",
      },
      stripe: {
        secret: get("STRIPE_SECRET"),
        webhook_secret: get("STRIPE_WEBHOOK_SECRET"),
        base_url: get("STRIPE_BASE_URL") ?? "https://api.stripe.com",
        currency: get("STRIPE_CURRENCY") ?? "EGP",
      },
      fake: {
        secret: get("EGYPT_PAYMENTS_FAKE_SECRET") ?? "fake-secret",
      },
    },
  };
}

/**
 * Accept the shorthand the spec shows for Node: `{ paymob: { secret_key } }`.
 *
 * Any top-level key that is not `default`, `currency`, `http` or `gateways` is
 * read as a gateway block, so both of these mean the same thing:
 *
 *     createEgyptPayments({ paymob: { secret_key: "sk" } })
 *     createEgyptPayments({ gateways: { paymob: { secret_key: "sk" } } })
 */
export function normalizeConfig(config: EgyptPaymentsConfig | undefined): EgyptPaymentsConfig {
  if (config === undefined || config === null) return {};

  const out: EgyptPaymentsConfig = {};
  const gateways: Record<string, GatewayConfig> = {};

  for (const [key, value] of Object.entries(config)) {
    if (RESERVED_KEYS.has(key)) {
      out[key] = value;
      continue;
    }
    if (!isPlainObject(value)) {
      throw new PaymentError(
        `Unknown config key '${key}'. Expected 'default', 'currency', 'http', 'gateways', ` +
          "or a gateway name whose value is an object.",
      );
    }
    gateways[key] = value as GatewayConfig;
  }

  const declared = isPlainObject(out.gateways) ? (out.gateways as Record<string, GatewayConfig>) : {};
  const merged: Record<string, GatewayConfig> = {};
  for (const [name, block] of Object.entries(declared)) {
    merged[name] = deepCopy(block) as GatewayConfig;
  }
  for (const [name, block] of Object.entries(gateways)) {
    const target = merged[name] ?? {};
    mergeInto(target, block);
    merged[name] = target;
  }
  out.gateways = merged;
  return out;
}

/** Deep-merge `override` into `base` without mutating either. */
export function mergeConfig(
  base: ResolvedConfig,
  override: EgyptPaymentsConfig | undefined,
): ResolvedConfig {
  const result = deepCopy(base) as ResolvedConfig;
  const normalized = normalizeConfig(override);
  if (normalized !== undefined && normalized !== null) {
    mergeInto(result as unknown as Record<string, unknown>, normalized as Record<string, unknown>);
  }
  return result;
}

function mergeInto(target: Record<string, unknown>, override: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const existing = target[key];
    if (isPlainObject(value) && isPlainObject(existing)) {
      mergeInto(existing as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      target[key] = deepCopy(value);
    }
  }
}

function deepCopy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => deepCopy(item));
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      copy[key] = deepCopy(item);
    }
    return copy;
  }
  return value;
}

function isPlainObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
