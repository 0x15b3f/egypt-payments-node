/**
 * Shared test fixtures: a recording transport and a client with test credentials.
 *
 * Same idea as Laravel's `Http::fake()` in the PHP suite and the Python port's
 * FakeTransport: one entry per host, so a test can assert the exact request a
 * driver sends.
 */

import { HttpResponse } from "../src/index.js";
import type { HttpRequest, Transport } from "../src/index.js";
import { EgyptPayments } from "../src/index.js";
import type { EgyptPaymentsConfig } from "../src/index.js";

type Answer = HttpResponse | string | Record<string, unknown> | unknown[] | (() => HttpResponse);

export class RecordingTransport implements Transport {
  readonly requests: HttpRequest[] = [];
  private readonly routes: Array<[string, Answer]>;

  constructor(routes: Record<string, Answer> = {}) {
    this.routes = Object.entries(routes);
  }

  async send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);

    for (const [pattern, answer] of this.routes) {
      if (request.url.includes(pattern)) return toResponse(answer);
    }

    return new HttpResponse({ status: 200, body: "{}" });
  }

  get last(): HttpRequest {
    if (this.requests.length === 0) throw new Error("no request was sent");
    return this.requests[this.requests.length - 1]!;
  }

  only(): HttpRequest {
    if (this.requests.length !== 1) {
      throw new Error(`expected one request, got ${this.requests.length}`);
    }
    return this.requests[0]!;
  }
}

function toResponse(answer: Answer): HttpResponse {
  if (answer instanceof HttpResponse) return answer;
  if (typeof answer === "function") return (answer as () => HttpResponse)();
  if (typeof answer === "string") return new HttpResponse({ status: 200, body: answer });
  return new HttpResponse({ status: 200, body: JSON.stringify(answer) });
}

export function bodyJson(request: HttpRequest): Record<string, unknown> {
  if (request.jsonBody === undefined || request.jsonBody === null) {
    throw new Error("this request carried no JSON body");
  }
  return request.jsonBody as Record<string, unknown>;
}

export function formDict(request: HttpRequest): Record<string, string> {
  if (request.form === undefined || request.form === null) {
    throw new Error("this request carried no form body");
  }
  return Object.fromEntries(request.form);
}

export const TEST_CONFIG: EgyptPaymentsConfig = {
  default: "paymob",
  currency: "EGP",
  http: { timeout: 30, connect_timeout: 10 },
  gateways: {
    paymob: {
      secret_key: "sk_test_paymob",
      public_key: "pk_test_paymob",
      api_key: "api_key_paymob",
      hmac_secret: "hmac_secret_paymob",
      integration_ids: { card: 123456, wallet: 654321 },
    },
    fawry: {
      merchant_code: "merchant_code_fawry",
      secure_key: "secure_key_fawry",
      sandbox: true,
    },
    kashier: {
      merchant_id: "MID-123-123",
      api_key: "kashier_api_key",
      secret_key: "kashier_secret_key",
      sandbox: true,
    },
    geidea: {
      public_key: "geidea_public_key",
      api_password: "geidea_api_password",
      region: "egypt",
    },
    stripe: {
      secret: "sk_test_stripe",
      webhook_secret: "whsec_test",
    },
    fake: { secret: "fake-secret" },
  },
};

/** A deep copy of {@link TEST_CONFIG}, so a test can mutate its client freely. */
export function testConfig(): EgyptPaymentsConfig {
  return JSON.parse(JSON.stringify(TEST_CONFIG)) as EgyptPaymentsConfig;
}

export function makeClient(
  transport: Transport = new RecordingTransport(),
  overrides: EgyptPaymentsConfig = {},
): EgyptPayments {
  const config = testConfig();
  for (const [key, value] of Object.entries(overrides)) {
    config[key] = value;
  }
  return new EgyptPayments(config, { transport, env: {} });
}
