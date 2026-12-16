import {
  assertCapability,
  ConfigError,
  InvalidArgumentError,
  normalizeWebhookRequest,
  parseJsonObject,
  pickSigned,
  type RawWebhookRequest,
  Redactor,
  requireEventType,
  SignatureVerificationError,
  safeEqualHex,
  sha256,
  verifyWebhook,
} from "@bawabajs/core";
import { FAWRY_CAPABILITIES, GATEWAY } from "./constants.js";
import { formatAmount } from "./signature.js";

export { GATEWAY } from "./constants.js";

// Server notification V2, from fawry.md §4 (Secondary, FWY-03). The order of this list is the signing order.
export const NOTIFICATION_SIGNED_FIELDS: readonly string[] = Object.freeze([
  "fawryRefNumber",
  "merchantRefNumber",
  "paymentAmount",
  "orderAmount",
  "orderStatus",
  "paymentMethod",
  "paymentRefrenceNumber",
]);

export type FawryOrderStatus = "NEW" | "UNPAID" | "PAID" | "EXPIRED" | "CANCELED" | "CANCELLED" | "REFUNDED" | "PARTIAL_REFUNDED" | "FAILED";

export const FAWRY_ORDER_STATUSES: readonly FawryOrderStatus[] = Object.freeze([
  "NEW",
  "UNPAID",
  "PAID",
  "EXPIRED",
  "CANCELED",
  "CANCELLED",
  "REFUNDED",
  "PARTIAL_REFUNDED",
  "FAILED",
] as const);

export const NOTIFICATION_ALGORITHM = "SHA-256 over the signed fields with the secure key appended";

export interface FawryNotificationOptions {
  readonly secureKey: string;
  readonly allowBeta?: boolean;
}

export interface FawryNotification {
  readonly orderStatus: FawryOrderStatus;
  // Only the seven fields covered by messageSignature, as received. Fawry joins them with no separator, so characters
  // can shift between neighbouring fields under the same signature: match on fawryRefNumber and confirm with a status query.
  readonly signed: Readonly<Record<string, unknown>>;
  // The whole body, untrusted: customer data, fees, items and times are not signed.
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface FawryNotificationReport {
  readonly valid: boolean;
  readonly reason: string;
  readonly algorithm: string;
  readonly signedString: string | undefined;
  readonly expected: string | undefined;
  readonly received: string | undefined;
}

const AMOUNT_FIELDS: ReadonlySet<string> = new Set(["paymentAmount", "orderAmount"]);
const MD5_HEX = /^[0-9a-f]{32}$/i;
const V1_MESSAGE = "This looks like a Fawry V1 notification (MD5), which Bawaba refuses: switch the notification to V2";

function signedValue(name: string, value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }

  if (AMOUNT_FIELDS.has(name)) {
    return formatAmount(value, name);
  }

  if (typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value))) {
    return String(value);
  }

  throw new InvalidArgumentError(`The signed field ${name} has a value Fawry doesn't sign`, { gateway: GATEWAY });
}

// Missing fields sign as "", and amounts are written with exactly 2 decimals (250 → "250.00").
export function notificationSignedString(body: Readonly<Record<string, unknown>>): string {
  return NOTIFICATION_SIGNED_FIELDS.map((name) => signedValue(name, Object.hasOwn(body, name) ? body[name] : undefined)).join("");
}

function assertSecureKey(options: FawryNotificationOptions): void {
  if (typeof options?.secureKey !== "string" || options.secureKey === "") {
    throw new ConfigError("Fawry notifications need the secureKey", { gateway: GATEWAY });
  }
}

async function verifyBody(body: Readonly<Record<string, unknown>>, secureKey: string): Promise<boolean> {
  const received = body.messageSignature;

  if (typeof received === "string" && MD5_HEX.test(received)) {
    throw new SignatureVerificationError(V1_MESSAGE, { gateway: GATEWAY });
  }

  return safeEqualHex(await sha256(`${notificationSignedString(body)}${secureKey}`), received);
}

// Verifies messageSignature over the raw body before anything else, then requires a known orderStatus (fail closed).
export async function constructNotification(input: RawWebhookRequest, options: FawryNotificationOptions): Promise<FawryNotification> {
  assertSecureKey(options);
  assertCapability(FAWRY_CAPABILITIES, "webhooks.notification", { allowBeta: options.allowBeta === true, gateway: GATEWAY });

  return verifyWebhook(input, {
    gateway: GATEWAY,
    verify: (request) => verifyBody(parseJsonObject(request.body), options.secureKey),
    parse: (request) => {
      const raw = parseJsonObject(request.body);
      const orderStatus = requireEventType(raw.orderStatus, FAWRY_ORDER_STATUSES, GATEWAY);

      return { orderStatus, signed: pickSigned(raw, NOTIFICATION_SIGNED_FIELDS), raw };
    },
  });
}

function report(
  valid: boolean,
  reason: string,
  details: Partial<Omit<FawryNotificationReport, "valid" | "reason" | "algorithm">> = {},
): FawryNotificationReport {
  return { valid, reason, algorithm: NOTIFICATION_ALGORITHM, signedString: details.signedString, expected: details.expected, received: details.received };
}

function receivedSignature(body: Readonly<Record<string, unknown>>): string | undefined {
  return typeof body.messageSignature === "string" ? body.messageSignature : undefined;
}

async function explain(input: unknown, secureKey: string): Promise<FawryNotificationReport> {
  let body: Readonly<Record<string, unknown>>;

  try {
    body = parseJsonObject(normalizeWebhookRequest(input).body);
  } catch (error) {
    return report(false, (error as Error).message);
  }

  const received = receivedSignature(body);

  if (received === undefined) {
    return report(false, "messageSignature is missing or not a string");
  }

  if (MD5_HEX.test(received)) {
    return report(false, V1_MESSAGE, { received });
  }

  let signedString: string;

  try {
    signedString = notificationSignedString(body);
  } catch (error) {
    return report(false, (error as Error).message, { received });
  }

  const expected = await sha256(`${signedString}${secureKey}`);

  if (!safeEqualHex(expected, received)) {
    return report(false, "messageSignature does not match the signed fields", { signedString, expected, received });
  }

  if (!(FAWRY_ORDER_STATUSES as readonly unknown[]).includes(body.orderStatus)) {
    return report(false, "The signature is valid, but orderStatus is missing or unknown", { signedString, expected, received });
  }

  return report(true, "The signature is valid", { signedString, expected, received });
}

// Explains a verification result for debugging. It never throws, never includes the secure key, and, like
// constructNotification, reports nothing as valid until the caller opts in to the beta recipe.
export async function inspectNotification(input: unknown, options: FawryNotificationOptions): Promise<FawryNotificationReport> {
  const secureKey = options?.secureKey;

  if (typeof secureKey !== "string" || secureKey === "") {
    return report(false, "The secureKey is not configured");
  }

  if (options.allowBeta !== true) {
    return report(false, "webhooks.notification is beta: pass allowBeta: true");
  }

  const result = await explain(input, secureKey);

  return new Redactor([secureKey]).redactValue(result) as FawryNotificationReport;
}
