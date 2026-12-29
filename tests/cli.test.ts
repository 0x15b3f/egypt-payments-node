/** The CLI twin of `php artisan egypt-payments:check`. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { check, main } from "../src/cli.js";

function capture<T>(run: () => T): { result: T; out: string; err: string } {
  const out: string[] = [];
  const err: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...parts: unknown[]) => void out.push(parts.join(" "));
  console.error = (...parts: unknown[]) => void err.push(parts.join(" "));
  try {
    const result = run();
    return { result, out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

function withEnv<T>(values: Record<string, string>, run: () => T): T {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }
  try {
    return run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}


test("check prints the capability table", () => {
  const { result, out } = withEnv({ EGYPT_PAYMENTS_GATEWAY: "fake" }, () =>
    capture(() => main(["check"])),
  );

  assert.match(out, /default gateway: fake/);
  assert.match(out, /paymob/);
  assert.match(out, /geidea/);
  assert.match(out, /configuration/);
  assert.equal(result, 1); // other drivers still miss their credentials
});

test("check exits zero when every driver is configured", () => {
  const { result, out } = withEnv(
    {
      PAYMOB_SECRET_KEY: "s",
      PAYMOB_PUBLIC_KEY: "p",
      PAYMOB_HMAC_SECRET: "h",
      KASHIER_MERCHANT_ID: "m",
      KASHIER_API_KEY: "a",
      KASHIER_SECRET_KEY: "s",
      FAWRY_MERCHANT_CODE: "c",
      FAWRY_SECURE_KEY: "s",
      GEIDEA_PUBLIC_KEY: "p",
      GEIDEA_API_PASSWORD: "p",
      STRIPE_SECRET: "s",
      STRIPE_WEBHOOK_SECRET: "w",
    },
    () => capture(() => main([])),
  );

  assert.equal(result, 0);
  assert.match(out, /ready/);
});

test("help and unknown commands", () => {
  const help = capture(() => main(["--help"]));
  assert.equal(help.result, 0);
  assert.match(help.out, /usage:/);

  const unknown = capture(() => main(["nope"]));
  assert.equal(unknown.result, 2);
  assert.match(unknown.err, /unknown command/);
});

test("both command names work", () => {
  for (const command of ["check", "capabilities"]) {
    const { result, out } = withEnv({ EGYPT_PAYMENTS_GATEWAY: "fake" }, () =>
      capture(() => main([command])),
    );
    assert.ok(result === 0 || result === 1);
    assert.match(out, /gateway/);
  }
});

test("check reports the credentials each driver is missing", () => {
  const { out } = withEnv({}, () => capture(() => check()));

  assert.match(out, /paymob\s+missing: secret_key, public_key, hmac_secret/);
  assert.match(out, /fake\s+ready/);
});
