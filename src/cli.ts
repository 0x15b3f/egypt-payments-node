#!/usr/bin/env node
/**
 * `npx egypt-payments check` prints every driver's capabilities and whether its
 * keys are set: the Node twin of `php artisan egypt-payments:check` and
 * `python -m egypt_payments check`.
 */

import { EgyptPayments } from "./client.js";
import { PaymentError } from "./errors.js";

/** The credentials each driver needs for its main operation. */
const REQUIRED: Record<string, string[]> = {
  paymob: ["secret_key", "public_key", "hmac_secret"],
  kashier: ["merchant_id", "api_key", "secret_key"],
  fawry: ["merchant_code", "secure_key"],
  geidea: ["public_key", "api_password"],
  stripe: ["secret", "webhook_secret"],
  fake: ["secret"],
};

function yes(flag: boolean): string {
  return flag ? "yes" : "-";
}

export function check(): number {
  const client = new EgyptPayments();
  const rows = client.capabilities();
  const names = Object.keys(rows);
  const width = Math.max(7, ...names.map((name) => name.length));

  console.log(`egypt-payments  default gateway: ${client.defaultGateway}`);

  console.log(
    `\n${"gateway".padEnd(width)}  checkout  request  refund  partial  void  status  methods`,
  );
  for (const [name, caps] of Object.entries(rows)) {
    const methods = (caps.methods as string[]).join(", ");
    console.log(
      `${name.padEnd(width)}  ${yes(Boolean(caps.hosted_checkout)).padEnd(8)}  ` +
        `${yes(Boolean(caps.payment_request)).padEnd(7)}  ${yes(Boolean(caps.refund)).padEnd(6)}  ` +
        `${yes(Boolean(caps.partial_refund)).padEnd(7)}  ${yes(Boolean(caps.void)).padEnd(4)}  ` +
        `${yes(Boolean(caps.status)).padEnd(6)}  ${methods}`,
    );
  }

  console.log("\nconfiguration");
  let missing = 0;
  for (const name of names) {
    try {
      const gateway = client.gateway(name);
      const required = REQUIRED[name] ?? [];
      const absent = required.filter((key) => {
        const value = client.gatewayConfig(name)[key];
        return value === undefined || value === null || value === "";
      });
      if (absent.length > 0) {
        missing += 1;
        console.log(`  ${name.padEnd(width)}  missing: ${absent.join(", ")}`);
      } else {
        console.log(`  ${name.padEnd(width)}  ready`);
      }
      void gateway;
    } catch (error) {
      if (error instanceof PaymentError) {
        console.log(`  ${name.padEnd(width)}  ${error.message}`);
        missing += 1;
      } else {
        throw error;
      }
    }
  }

  return missing === 0 ? 0 : 1;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const command = argv[0] ?? "check";

  if (command === "check" || command === "capabilities") return check();
  if (command === "-h" || command === "--help" || command === "help") {
    console.log("usage: egypt-payments [check]");
    return 0;
  }

  console.error(`unknown command: ${command}\nusage: egypt-payments [check]`);
  return 2;
}

const isEntryPoint = (): boolean => {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return /(^|\/)cli\.(js|ts)$/.test(entry);
};

if (isEntryPoint()) {
  process.exit(main());
}
