/** The six bundled drivers. */

import type { GatewayConfig } from "../config.js";
import type { Transport } from "../transport.js";
import { Gateway } from "./base.js";
import { FakeGateway } from "./fake.js";
import { FawryGateway } from "./fawry.js";
import { GeideaGateway } from "./geidea.js";
import { KashierGateway } from "./kashier.js";
import { PaymobGateway } from "./paymob.js";
import { StripeGateway } from "./stripe.js";

/** How the client builds one driver: `(config, transport) => Gateway`. */
export type GatewayFactory = (config: GatewayConfig, transport: Transport) => Gateway;

export const DEFAULT_FACTORIES: Record<string, GatewayFactory> = {
  paymob: (config, transport) => new PaymobGateway(config, transport),
  kashier: (config, transport) => new KashierGateway(config, transport),
  fawry: (config, transport) => new FawryGateway(config, transport),
  geidea: (config, transport) => new GeideaGateway(config, transport),
  stripe: (config, transport) => new StripeGateway(config, transport),
  fake: (config, transport) => new FakeGateway(config, transport),
};

export { FakeGateway, FawryGateway, Gateway, GeideaGateway, KashierGateway, PaymobGateway, StripeGateway };
export { flattenForm } from "./stripe.js";
