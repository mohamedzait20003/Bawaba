import { type Capabilities, defineCapabilities } from "@bawabajs/core";

export const GATEWAY = "fawry";

export type FawryCapability =
  | "charges.create"
  | "payments.status"
  | "refunds.create"
  | "orders.cancelUnpaid"
  | "webhooks.notification"
  | "paymentMethod.PAYATFAWRY"
  | "checkout.init"
  | "capture";

// Nothing has been proven in a Fawry sandbox, so nothing is supported yet (docs/logs/validation.md).
export const FAWRY_CAPABILITIES: Capabilities<FawryCapability> = defineCapabilities({
  "charges.create": "beta",
  "payments.status": "beta",
  "refunds.create": "beta",
  "orders.cancelUnpaid": "beta",
  "webhooks.notification": "beta",
  "paymentMethod.PAYATFAWRY": "beta",
  "checkout.init": "unsupported",
  capture: "unsupported",
});
