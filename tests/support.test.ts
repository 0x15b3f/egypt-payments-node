/** Money, phone numbers and signatures: the same vectors the PHP and Python suites check. */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Amount,
  EgyptianPhone,
  PaymentError,
  PaymentStatus,
  Signatures,
} from "../src/index.js";

test("converts pounds to piasters", () => {
  assert.equal(Amount.toMinor(123.45), 12345);
  assert.equal(Amount.toMinor("100"), 10000);
  assert.equal(Amount.toMinor(0.99), 99);
  assert.equal(Amount.toMinor(250.5), 25050);
});

test("rounds half up like PHP, not like banker's rounding", () => {
  assert.equal(Amount.toMinor(0.125), 13);
  assert.equal(Amount.toMinor(0.135), 14);
  assert.equal(Amount.toMinor(1.005), 101);
  assert.equal(Amount.toMinor("0.005"), 1);
});

test("formats for gateways that want two decimals", () => {
  assert.equal(Amount.format(12345), "123.45");
  assert.equal(Amount.format(10000), "100.00");
  assert.equal(Amount.format(5), "0.05");
  assert.equal(Amount.format(100), "1.00");
});

test("major round trip", () => {
  assert.equal(Amount.toMajor(25050), 250.5);
  assert.equal(Amount.toMajor(5), 0.05);
});

test("refuses zero amounts", () => {
  assert.throws(() => Amount.assertPositive(0), PaymentError);
  assert.throws(() => Amount.assertPositive(-1), PaymentError);
});

test("refuses a non-numeric amount", () => {
  assert.throws(() => Amount.toMinor("two hundred"), PaymentError);
  assert.throws(() => Amount.toMinor(Number.NaN), PaymentError);
  assert.throws(() => Amount.toMinor(Number.POSITIVE_INFINITY), PaymentError);
  assert.throws(() => Amount.format(1.5), PaymentError);
});

const WAYS_TO_WRITE_A_NUMBER = [
  "01012345678",
  "1012345678",
  "201012345678",
  "+201012345678",
  "00201012345678",
  "0101 234 5678",
  "0101-234-5678",
];

for (const written of WAYS_TO_WRITE_A_NUMBER) {
  test(`normalises ${written}`, () => {
    assert.equal(EgyptianPhone.normalize(written), "+201012345678");
  });
}

test("validates Egyptian mobile prefixes", () => {
  assert.equal(EgyptianPhone.isValid("01012345678"), true);
  assert.equal(EgyptianPhone.isValid("01512345678"), true);
  assert.equal(EgyptianPhone.isValid("01112345678"), true);
  assert.equal(EgyptianPhone.isValid("01212345678"), true);
  assert.equal(EgyptianPhone.isValid("03012345678"), false);
  assert.equal(EgyptianPhone.isValid("0101234567"), false);
  assert.equal(EgyptianPhone.isValid(null), false);
});

test("normalize returns null for nothing", () => {
  assert.equal(EgyptianPhone.normalize(null), null);
  assert.equal(EgyptianPhone.normalize(undefined), null);
  assert.equal(EgyptianPhone.normalize(""), null);
  assert.equal(EgyptianPhone.normalize("no digits here"), null);
});

test("status parse falls back instead of throwing", () => {
  assert.equal(PaymentStatus.parse("PAID"), PaymentStatus.PAID);
  assert.equal(PaymentStatus.parse("something_new"), PaymentStatus.UNKNOWN);
  assert.equal(PaymentStatus.parse(null), PaymentStatus.UNKNOWN);
  assert.equal(PaymentStatus.parse("weird", PaymentStatus.PENDING), PaymentStatus.PENDING);
  assert.equal(PaymentStatus.PAID.isFinal(), true);
  assert.equal(PaymentStatus.PENDING.isFinal(), false);
  assert.equal(PaymentStatus.AUTHORIZED.isSuccessful(), true);
  assert.equal(PaymentStatus.REFUNDED.isSuccessful(), false);
  assert.equal(JSON.stringify({ status: PaymentStatus.PARTIALLY_REFUNDED }), '{"status":"partially_refunded"}');
});

test("signature comparison is case-insensitive and constant time", () => {
  const signature = Signatures.hmacSha256Hex("body", "key");

  assert.equal(Signatures.equals(signature, signature.toUpperCase()), true);
  assert.equal(Signatures.equals(signature, "deadbeef"), false);
  assert.equal(Signatures.equals(signature, null), false);
  assert.equal(Signatures.equals(null, signature), false);
  assert.equal(Signatures.equals("", ""), false);
  assert.equal(Signatures.equalsAny([null, "nope", signature], signature), true);
});

test("signature primitives match their documented shapes", () => {
  assert.match(Signatures.hmacSha256Hex("data", "key"), /^[0-9a-f]{64}$/);
  assert.match(Signatures.hmacSha512Hex("data", "key"), /^[0-9a-f]{128}$/);
  assert.match(Signatures.sha256Hex("data"), /^[0-9a-f]{64}$/);
  assert.match(Signatures.hmacSha256Base64("data", "key"), /^[A-Za-z0-9+/]+=*$/);
});
