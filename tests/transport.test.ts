/** The transport against a real local HTTP server: no mocks, real sockets. */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { test } from "node:test";

import { FetchTransport, HttpResponse, PaymentError, urlWithParams } from "../src/index.js";
import type { HttpRequest } from "../src/index.js";

interface Received {
  method: string;
  path: string;
  body: string;
  contentType: string | undefined;
  authorization: string | undefined;
}

async function startServer(
  handler: (request: IncomingMessage, response: ServerResponse, received: Received) => void,
): Promise<{ url: string; received: Received; close: () => Promise<void> }> {
  const received: Received = {
    method: "",
    path: "",
    body: "",
    contentType: undefined,
    authorization: undefined,
  };

  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.method = request.method ?? "";
      received.path = request.url ?? "";
      received.body = Buffer.concat(chunks).toString("utf8");
      received.contentType = request.headers["content-type"];
      received.authorization = request.headers.authorization;
      handler(request, response, received);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");

  return {
    url: `http://127.0.0.1:${address.port}`,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function jsonAnswer(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, { "Content-Type": "application/json", "Content-Length": String(body.length) });
  response.end(body);
}

test("posts JSON with the headers the driver set", async () => {
  const server = await startServer((_request, response) => jsonAnswer(response, 200, { ok: true }));

  try {
    const response = await new FetchTransport().send({
      method: "POST",
      url: `${server.url}/v1/intention/`,
      headers: { Authorization: "Token sk_test" },
      jsonBody: { amount: 10000 },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(response.json(), { ok: true });
    assert.equal(server.received.path, "/v1/intention/");
    assert.equal(server.received.contentType, "application/json");
    assert.equal(server.received.authorization, "Token sk_test");
    assert.deepEqual(JSON.parse(server.received.body), { amount: 10000 });
  } finally {
    await server.close();
  }
});

test("sends form bodies the way Stripe expects", async () => {
  const server = await startServer((_request, response) => jsonAnswer(response, 200, { ok: true }));

  try {
    await new FetchTransport().send({
      method: "POST",
      url: `${server.url}/v1/checkout/sessions`,
      form: [
        ["mode", "payment"],
        ["line_items[0][quantity]", "1"],
      ],
    });

    assert.equal(server.received.contentType, "application/x-www-form-urlencoded");
    assert.equal(server.received.body, "mode=payment&line_items%5B0%5D%5Bquantity%5D=1");
  } finally {
    await server.close();
  }
});

test("puts query parameters on the url and skips empty ones", async () => {
  const server = await startServer((_request, response) => jsonAnswer(response, 200, { ok: true }));

  try {
    await new FetchTransport().send({
      method: "GET",
      url: `${server.url}/ECommerceWeb/Fawry/payments/status/v2`,
      params: { merchantRefNumber: "ORDER-77", signature: "abc", skip: null },
    });

    assert.ok(server.received.path.startsWith("/ECommerceWeb/Fawry/payments/status/v2?"));
    assert.ok(server.received.path.includes("merchantRefNumber=ORDER-77"));
    assert.ok(!server.received.path.includes("skip"));
  } finally {
    await server.close();
  }
});

test("a non-2xx answer is returned, not thrown", async () => {
  const server = await startServer((_request, response) => jsonAnswer(response, 404, { error: "nope" }));

  try {
    const response = await new FetchTransport().send({
      method: "POST",
      url: `${server.url}/nope`,
      jsonBody: {},
    });

    assert.equal(response.status, 404);
    assert.equal(response.ok, false);
    assert.deepEqual(response.json(), { error: "nope" });
  } finally {
    await server.close();
  }
});

test("a dead host raises a PaymentError", async () => {
  await assert.rejects(
    () =>
      new FetchTransport().send({ method: "GET", url: "http://127.0.0.1:1/nothing", timeout: 2 }),
    PaymentError,
  );
});

test("a timeout raises a PaymentError", async () => {
  const server = await startServer(() => {
    // Never answer.
  });

  try {
    await assert.rejects(
      () => new FetchTransport().send({ method: "GET", url: `${server.url}/slow`, timeout: 0.2 }),
      PaymentError,
    );
  } finally {
    await server.close();
  }
});

test("urlWithParams keeps the existing query string", () => {
  assert.equal(
    urlWithParams({ method: "GET", url: "https://x.test/a?b=1", params: { c: 2 } }),
    "https://x.test/a?b=1&c=2",
  );
  assert.equal(urlWithParams({ method: "GET", url: "https://x.test/a" }), "https://x.test/a");
  assert.equal(
    urlWithParams({ method: "GET", url: "https://x.test/a", params: { flag: true } }),
    "https://x.test/a?flag=true",
  );
});

test("HttpResponse reads JSON safely", () => {
  assert.equal(new HttpResponse({ status: 200, body: "" }).json(), null);
  assert.deepEqual(new HttpResponse({ status: 200, body: "not json" }).json(), null);
  assert.deepEqual(new HttpResponse({ status: 200, body: "[1,2]" }).jsonObject(), {});
  assert.equal(new HttpResponse({ status: 204, body: "" }).ok, true);
  assert.equal(new HttpResponse({ status: 500 }).ok, false);
});

test("the request type accepts the fields the drivers set", () => {
  const request: HttpRequest = {
    method: "POST",
    url: "https://example.test",
    headers: { "api-key": "k" },
    params: { a: 1 },
    jsonBody: { b: 2 },
    form: [["c", "3"]],
    timeout: 30,
    connectTimeout: 10,
  };

  assert.equal(request.method, "POST");
});
