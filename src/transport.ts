/**
 * HTTP transport.
 *
 * Drivers build an {@link HttpRequest} and hand it to a transport. The default
 * transport uses the global `fetch` that ships with Node 18, so the package has
 * no dependencies at all. Swap it for your own client (or for a recording
 * transport in tests) when you want pooling, proxies or a custom TLS setup.
 */

import { PaymentError } from "./errors.js";
import { phpStr } from "./support.js";

/** Request headers as Node gives them: a value may be repeated. */
export type HeaderBag = Record<string, string | string[] | undefined>;

/** Query string parameters as most frameworks give them. */
export type QueryBag = Record<string, string | undefined>;

/** One HTTP call a driver wants to make. */
export interface HttpRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  /** Query parameters; `null` and `undefined` values are dropped. */
  params?: Record<string, unknown>;
  jsonBody?: unknown;
  form?: Array<[string, string]>;
  /** Overall request timeout in seconds. */
  timeout?: number;
  /** Kept for config parity with the other ports; `fetch` has a single timeout. */
  connectTimeout?: number;
}

/** A gateway's answer, whether it was a 2xx or not. */
export class HttpResponse {
  readonly status: number;
  readonly body: string;
  readonly headers: Record<string, string>;

  constructor(init: { status: number; body?: string; headers?: Record<string, string> }) {
    this.status = init.status;
    this.body = init.body ?? "";
    this.headers = { ...(init.headers ?? {}) };
  }

  /** The body as text. Kept for parity with the Python port's `response.text`. */
  get text(): string {
    return this.body;
  }

  get ok(): boolean {
    return this.status >= 200 && this.status < 300;
  }

  /** The parsed body, or `null` when the body was empty or not JSON. */
  json(): unknown {
    if (this.body === "") return null;
    try {
      return JSON.parse(this.body) as unknown;
    } catch {
      return null;
    }
  }

  /** The parsed body when it is a JSON object, otherwise an empty object. */
  jsonObject(): Record<string, unknown> {
    const payload = this.json();
    if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
      return payload as Record<string, unknown>;
    }
    return {};
  }
}

/** Anything that can send an {@link HttpRequest}. */
export interface Transport {
  send(request: HttpRequest): Promise<HttpResponse>;
}

/** Append the query parameters a driver asked for, skipping empty ones. */
export function urlWithParams(request: HttpRequest): string {
  const params = request.params;
  if (params === undefined || params === null) return request.url;

  const pairs: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined) continue;
    pairs.push([key, typeof value === "boolean" ? phpStr(value) : String(value)]);
  }
  if (pairs.length === 0) return request.url;

  const query = new URLSearchParams(pairs).toString();
  const separator = request.url.includes("?") ? "&" : "?";
  return `${request.url}${separator}${query}`;
}

/**
 * Default transport: `fetch` from Node itself, no dependencies, no extra packages.
 *
 * `fetch` applies one overall timeout; `connectTimeout` is accepted so the same
 * config object works in every port, but only the overall timeout is enforced.
 */
export class FetchTransport implements Transport {
  async send(request: HttpRequest): Promise<HttpResponse> {
    const url = urlWithParams(request);
    const headers: Record<string, string> = { ...(request.headers ?? {}) };

    let body: string | undefined;
    if (request.jsonBody !== undefined && request.jsonBody !== null) {
      body = JSON.stringify(request.jsonBody);
      if (headers["Content-Type"] === undefined) headers["Content-Type"] = "application/json";
    } else if (request.form !== undefined && request.form !== null) {
      body = new URLSearchParams(request.form).toString();
      if (headers["Content-Type"] === undefined) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      }
    }

    if (headers["Accept"] === undefined) headers["Accept"] = "application/json";
    if (headers["User-Agent"] === undefined) headers["User-Agent"] = "egypt-payments-node/1.0.0";

    const seconds = request.timeout ?? 30;
    const timeoutMs = Math.max(1, Math.round(seconds * 1000));

    let response: Response;
    try {
      response = await fetch(url, {
        method: request.method.toUpperCase(),
        headers,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const host = safeHost(url);
      const reason = error instanceof Error ? error.message : String(error);
      throw new PaymentError(`Could not reach ${host}: ${reason}`);
    }

    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    return new HttpResponse({
      status: response.status,
      body: await response.text(),
      headers: responseHeaders,
    });
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
