/**
 * The client: one object, one gateway per name, the same five operations.
 *
 * Every operation returns a promise, which is what Node code expects. Webhook
 * verification and `capabilities()` are pure computation, so they stay
 * synchronous and can run inside a webhook handler without an extra tick.
 */

import {
  defaultConfig,
  mergeConfig,
} from "./config.js";
import type { Env, EgyptPaymentsConfig, GatewayConfig, ResolvedConfig } from "./config.js";
import { PaymentError } from "./errors.js";
import { DEFAULT_FACTORIES } from "./gateways/index.js";
import type { GatewayFactory } from "./gateways/index.js";
import type {
  FakeGateway,
  FawryGateway,
  GeideaGateway,
  KashierGateway,
  PaymobGateway,
  StripeGateway,
} from "./gateways/index.js";
import type { Gateway } from "./gateways/base.js";
import { FetchTransport } from "./transport.js";
import type { HeaderBag, QueryBag, Transport } from "./transport.js";
import type { WebhookEvent } from "./types.js";

/** Options for {@link EgyptPayments}: a custom transport, or a fake environment. */
export interface ClientOptions {
  /** Anything that can send an HTTP request; defaults to the built-in `fetch` transport. */
  transport?: Transport;
  /** Where to read the `PAYMOB_SECRET_KEY`-style variables from; defaults to `process.env`. */
  env?: Env;
}

/** Entry point: `const client = new EgyptPayments()` then `client.gateway("paymob")`. */
export class EgyptPayments {
  private readonly resolved: ResolvedConfig;
  private readonly httpTransport: Transport;
  private readonly factories: Record<string, GatewayFactory>;

  constructor(config?: EgyptPaymentsConfig, options: ClientOptions = {}) {
    this.resolved = mergeConfig(defaultConfig(options.env ?? process.env), config);
    this.httpTransport = options.transport ?? new FetchTransport();
    this.factories = { ...DEFAULT_FACTORIES };
  }

  // ------------------------------------------------------------------- config

  /** The merged configuration (defaults + environment + what you passed). */
  get config(): ResolvedConfig {
    return this.resolved;
  }

  get defaultGateway(): string {
    const configured = this.resolved.default;
    return configured === undefined || configured === null || configured === ""
      ? "paymob"
      : String(configured);
  }

  /** Every configured gateway name. */
  available(): string[] {
    return Object.keys(this.resolved.gateways ?? {});
  }

  /** Add or replace a driver: `register("mygateway", (config, transport) => new MyGateway(config, transport))`. */
  register(name: string, factory: GatewayFactory): void {
    this.factories[name] = factory;
  }

  // ----------------------------------------------------------------- gateways

  /**
   * Resolve one driver by name, defaulting to `EGYPT_PAYMENTS_GATEWAY`.
   *
   * The name is a literal, so `client.gateway("paymob")` is typed as a
   * `PaymobGateway` and its gateway-specific helpers (`hmacPayload`,
   * `webhookSignature`) are visible without a cast.
   */
  gateway(name: "paymob"): PaymobGateway;
  gateway(name: "kashier"): KashierGateway;
  gateway(name: "fawry"): FawryGateway;
  gateway(name: "geidea"): GeideaGateway;
  gateway(name: "stripe"): StripeGateway;
  gateway(name: "fake"): FakeGateway;
  gateway(name?: string): Gateway;
  gateway(name?: string): Gateway {
    const key = name ?? this.defaultGateway;
    const factory = this.factories[key];

    if (factory === undefined) {
      throw new PaymentError(
        `Unknown payment gateway '${key}'. Available: ${Object.keys(this.factories).sort().join(", ")}.`,
      );
    }

    return factory(this.gatewayConfig(key), this.httpTransport);
  }

  /** Every driver's capabilities at once, the same table the PHP artisan command prints. */
  capabilities(): Record<string, Record<string, unknown>> {
    const table: Record<string, Record<string, unknown>> = {};
    for (const name of this.available()) {
      table[name] = this.gateway(name).capabilities().toJSON();
    }
    return table;
  }

  /** One driver's config block, with the shared HTTP timeouts folded in. */
  gatewayConfig(name: string): GatewayConfig {
    const gateways = this.resolved.gateways ?? {};
    const block: GatewayConfig = { ...(gateways[name] ?? {}) };
    const http = this.resolved.http ?? { timeout: 30, connect_timeout: 10 };
    if (block.http_timeout === undefined) block.http_timeout = http.timeout ?? 30;
    if (block.http_connect_timeout === undefined) {
      block.http_connect_timeout = http.connect_timeout ?? 10;
    }
    return block;
  }

  // ----------------------------------------------------------------- webhooks

  /** Verify a gateway callback and return the event. Throws on a bad signature. */
  parseWebhook(
    gateway: string,
    payload: Record<string, unknown>,
    headers?: HeaderBag,
    query?: QueryBag,
    rawBody?: string | Uint8Array,
  ): WebhookEvent {
    return this.gateway(gateway).parseWebhook(payload, headers ?? {}, query ?? {}, rawBody);
  }
}

/** The factory the spec shows: `createEgyptPayments({ paymob: { secret_key: "sk" } })`. */
export function createEgyptPayments(
  config?: EgyptPaymentsConfig,
  options: ClientOptions = {},
): EgyptPayments {
  return new EgyptPayments(config, options);
}
