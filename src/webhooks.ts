/**
 * Webhook handling: verify, answer 200 / 401 / 422, and route by status.
 *
 * The PHP package ships a Laravel controller. Node has no single framework, so
 * this module gives the same behaviour as a plain function plus a thin Express
 * adapter; the README shows the same four lines for Fastify.
 */

import type { EgyptPayments } from "./client.js";
import { PaymentStatus } from "./enums.js";
import { InvalidSignatureError, PaymentError, UnsupportedOperationError } from "./errors.js";
import type { HeaderBag, QueryBag } from "./transport.js";
import { WebhookEvent } from "./types.js";

/** A callback per status: paid/authorized, pending, anything else. */
export type WebhookHandler = (event: WebhookEvent) => void | Promise<void>;

/** The callbacks {@link handleWebhook} and {@link dispatch} route to. */
export interface WebhookHandlers {
  onSuccess?: WebhookHandler;
  onPending?: WebhookHandler;
  onFailure?: WebhookHandler;
}

/** The HTTP answer a webhook endpoint should send. */
export interface WebhookResponse {
  status: number;
  body: { status: string; message?: string };
}

/**
 * Verify a callback and return `{ status, body }`: 200 ok, 401 bad signature, 422 unsupported.
 *
 * Same rules as the Laravel route: a bad signature answers 401 and nothing is
 * dispatched; a gateway that cannot verify callbacks answers 422.
 */
export async function handleWebhook(
  client: EgyptPayments,
  gateway: string,
  payload: Record<string, unknown>,
  headers?: HeaderBag,
  query?: QueryBag,
  rawBody?: string | Uint8Array,
  handlers: WebhookHandlers = {},
): Promise<WebhookResponse> {
  let event: WebhookEvent;
  try {
    event = client.parseWebhook(gateway, payload, headers, query, rawBody);
  } catch (error) {
    if (error instanceof InvalidSignatureError) {
      return { status: 401, body: { status: "invalid_signature", message: error.message } };
    }
    if (error instanceof UnsupportedOperationError) {
      return { status: 422, body: { status: "unsupported", message: error.message } };
    }
    throw error;
  }

  await dispatch(event, handlers);
  return { status: 200, body: { status: "ok" } };
}

/**
 * Route an event to the matching callback and return which one ran.
 *
 * Mirrors the PHP events: success (paid or authorized), pending, and anything
 * else is a failure. Always check `event.verified` yourself for gateways that
 * cannot verify signatures (Geidea).
 */
export async function dispatch(
  event: WebhookEvent,
  handlers: WebhookHandlers = {},
): Promise<"success" | "pending" | "failure"> {
  if (event.isSuccessful()) {
    if (handlers.onSuccess !== undefined) await handlers.onSuccess(event);
    return "success";
  }

  if (event.status === PaymentStatus.PENDING) {
    if (handlers.onPending !== undefined) await handlers.onPending(event);
    return "pending";
  }

  if (handlers.onFailure !== undefined) await handlers.onFailure(event);
  return "failure";
}

/** The parts of an Express request a webhook needs. */
export interface WebhookRequestLike {
  body?: unknown;
  headers?: HeaderBag;
  query?: QueryBag;
  /** The exact bytes received, if your body parser kept them. */
  rawBody?: string | Uint8Array;
  url?: string;
}

/** The parts of an Express response a webhook needs. */
export interface WebhookReplyLike {
  status(code: number): WebhookReplyLike;
  json(body: unknown): unknown;
}

/**
 * An Express handler: `app.post("/egypt-payments/webhook/:gateway", expressWebhookHandler(client, { onSuccess }))`.
 *
 * The signature schemes need the bytes the gateway sent, so parse the body with
 * the raw copy kept, for example:
 *
 *     app.use(express.json({ verify: (req, _res, buffer) => { req.rawBody = buffer; } }));
 *
 * Without `rawBody` the handler signs `JSON.stringify(req.body)`, which matches
 * the gateway only when that is byte-for-byte what arrived.
 */
export function expressWebhookHandler(
  client: EgyptPayments,
  handlers?: WebhookHandlers,
): (request: WebhookRequestLike, reply: WebhookReplyLike) => Promise<void>;
export function expressWebhookHandler(
  client: EgyptPayments,
  gateway: string | ((request: WebhookRequestLike) => string),
  handlers?: WebhookHandlers,
): (request: WebhookRequestLike, reply: WebhookReplyLike) => Promise<void>;
export function expressWebhookHandler(
  client: EgyptPayments,
  gatewayOrHandlers?: string | ((request: WebhookRequestLike) => string) | WebhookHandlers,
  maybeHandlers: WebhookHandlers = {},
): (request: WebhookRequestLike, reply: WebhookReplyLike) => Promise<void> {
  let gateway: string | ((request: WebhookRequestLike) => string) | undefined;
  let handlers: WebhookHandlers = maybeHandlers;

  if (typeof gatewayOrHandlers === "string" || typeof gatewayOrHandlers === "function") {
    gateway = gatewayOrHandlers;
  } else if (gatewayOrHandlers !== undefined && gatewayOrHandlers !== null) {
    handlers = gatewayOrHandlers;
  }

  return async (request, reply) => {
    const name = resolveGateway(gateway, request);
    const payload = isRecord(request.body) ? request.body : {};
    const rawBody = request.rawBody ?? JSON.stringify(request.body ?? {});

    const result = await handleWebhook(
      client,
      name,
      payload,
      request.headers,
      request.query,
      rawBody,
      handlers,
    );

    reply.status(result.status).json(result.body);
  };
}

function resolveGateway(
  gateway: string | ((request: WebhookRequestLike) => string) | undefined,
  request: WebhookRequestLike,
): string {
  if (typeof gateway === "function") return gateway(request);
  if (typeof gateway === "string" && gateway !== "") return gateway;

  const params = (request as { params?: Record<string, string> }).params;
  if (params?.gateway !== undefined) return params.gateway;

  const fromUrl = /\/webhook\/([A-Za-z0-9_-]+)/.exec(request.url ?? "");
  if (fromUrl !== null) return fromUrl[1]!;

  throw new PaymentError(
    "The webhook handler could not tell which gateway called: pass a gateway name, " +
      "or route the request as /egypt-payments/webhook/:gateway.",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
