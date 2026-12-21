import { type Capabilities, defineCapabilities } from "@bawabajs/core";

export const GATEWAY = "payfort";

export type ApsShaType = "SHA-256" | "SHA-512";

// HMAC-SHA256 and HMAC-SHA512 are left out until APS says what their key is (APS-01).
export const APS_SHA_TYPES: readonly ApsShaType[] = Object.freeze(["SHA-256", "SHA-512"] as const);

export type PayfortCapability =
  | "checkout.PURCHASE"
  | "checkout.AUTHORIZATION"
  | "payments.capture"
  | "payments.voidAuthorization"
  | "payments.refund"
  | "payments.checkStatus"
  | "webhooks.feedback"
  | "tokenization";

// Nothing has been proven in an APS sandbox, so nothing is supported yet (docs/logs/validation.md).
// Tokenization and the merchant page take raw card data, which Bawaba never handles.
export const PAYFORT_CAPABILITIES: Capabilities<PayfortCapability> = defineCapabilities({
  "checkout.PURCHASE": "beta",
  "checkout.AUTHORIZATION": "beta",
  "payments.capture": "beta",
  "payments.voidAuthorization": "beta",
  "payments.refund": "beta",
  "payments.checkStatus": "beta",
  "webhooks.feedback": "beta",
  tokenization: "unsupported",
});
