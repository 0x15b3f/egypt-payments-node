/**
 * egypt-payments: one API for Egyptian payment gateways.
 *
 * Write the checkout once, switch the gateway from config. Six drivers behind
 * one interface: Paymob, Kashier, Fawry, Geidea, Stripe (for entities outside
 * Egypt) and a fake for tests.
 *
 *     import { Customer, EgyptPayments, PaymentRequest } from "egypt-payments";
 *
 *     const client = new EgyptPayments();
 *     const payment = await client.gateway("paymob").createPayment(
 *       PaymentRequest.fromAmount(250.5, "ORD-1001", {
 *         description: "Tera guide subscription",
 *         customer: Customer.make("Ismail Mohamed", "ismail@example.com", "01012345678"),
 *         returnUrl: "https://example.com/checkout/return",
 *         webhookUrl: "https://example.com/egypt-payments/webhook/paymob",
 *       }),
 *     );
 *     console.log(payment.redirectUrl);
 */

export const VERSION = "1.0.0";

export { EgyptPayments, createEgyptPayments } from "./client.js";
export type { ClientOptions } from "./client.js";

export { PaymentMethod, PaymentStatus } from "./enums.js";
export type { PaymentMethodValue, PaymentStatusValue } from "./enums.js";

export {
  GatewayRequestError,
  InvalidSignatureError,
  PaymentError,
  UnsupportedOperationError,
} from "./errors.js";

export { Amount, EgyptianPhone, Signatures } from "./support.js";
export type { AmountInput } from "./support.js";

export { FetchTransport, HttpResponse, urlWithParams } from "./transport.js";
export type { HeaderBag, HttpRequest, QueryBag, Transport } from "./transport.js";

export {
  Capabilities,
  Customer,
  PaymentRequest,
  PaymentResult,
  RefundRequest,
  RefundResult,
  VoidRequest,
  VoidResult,
  WebhookEvent,
} from "./types.js";
export type {
  CapabilitiesInit,
  CustomerInit,
  PaymentRequestInit,
  PaymentRequestOptions,
  PaymentResultInit,
  RefundResultInit,
  VoidResultInit,
  WebhookEventInit,
} from "./types.js";

export {
  DEFAULT_FACTORIES,
  FakeGateway,
  FawryGateway,
  Gateway,
  GeideaGateway,
  KashierGateway,
  PaymobGateway,
  StripeGateway,
  flattenForm,
} from "./gateways/index.js";
export type { GatewayFactory } from "./gateways/index.js";
export { asText, dig, filtered } from "./gateways/base.js";

export {
  defaultConfig,
  mergeConfig,
  toBool,
} from "./config.js";
export type {
  EgyptPaymentsConfig,
  Env,
  GatewayConfig,
  HttpConfig,
  ResolvedConfig,
} from "./config.js";

export { dispatch, expressWebhookHandler, handleWebhook } from "./webhooks.js";
export type {
  WebhookHandler,
  WebhookHandlers,
  WebhookReplyLike,
  WebhookRequestLike,
  WebhookResponse,
} from "./webhooks.js";
