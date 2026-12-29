/**
 * The four error types every egypt-payments port throws.
 *
 * No driver ever throws a bare language error for a gateway failure, so
 * `catch (error) { if (error instanceof PaymentError) ... }` catches everything
 * this package throws.
 */

/** Base error for everything this package throws. */
export class PaymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentError";
  }
}

/** A gateway answered with a non-2xx status. */
export class GatewayRequestError extends PaymentError {
  /** The HTTP status the gateway returned, when there was one. */
  readonly status?: number;
  /** The decoded response body, when it was a JSON object. */
  readonly response: Record<string, unknown>;

  constructor(message: string, status?: number, response?: Record<string, unknown>) {
    super(message);
    this.name = "GatewayRequestError";
    this.status = status;
    this.response = { ...(response ?? {}) };
  }
}

/** A webhook signature could not be verified. */
export class InvalidSignatureError extends PaymentError {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSignatureError";
  }

  static forGateway(gateway: string): InvalidSignatureError {
    return new InvalidSignatureError(`The ${gateway} webhook signature could not be verified.`);
  }
}

/** A gateway cannot do this operation, and the package says so instead of faking it. */
export class UnsupportedOperationError extends PaymentError {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedOperationError";
  }

  static forGateway(gateway: string, operation: string): UnsupportedOperationError {
    return new UnsupportedOperationError(`The ${gateway} driver does not support ${operation}.`);
  }
}
