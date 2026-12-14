import { InvalidArgumentError, sha256 } from "@bawabajs/core";
import type { TestWebhookRequest } from "./webhook.js";

// An independent Fawry signer for tests, written from docs/specifications/gateways/fawry.md §4 without importing
// @bawabajs/fawry, so a misreading of the recipe in one doesn't hide in the other. Fawry's portal is unreachable,
// so the recipe is Secondary (FWY-03, FWY-12): a test that passes here proves our reading, not Fawry's behaviour.

export const GATEWAY = "fawry";

export interface SignedFawryNotification extends TestWebhookRequest {
  readonly signedString: string;
  readonly signature: string;
}

const TWO_DECIMALS = /^(\d+)(?:\.(\d{1,2}))?$/;

function text(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

function twoDecimals(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }

  const match = TWO_DECIMALS.exec(String(value));

  if (match === null) {
    throw new InvalidArgumentError("A Fawry test amount must be a non-negative number with at most 2 decimals");
  }

  return `${match[1]}.${(match[2] ?? "").padEnd(2, "0")}`;
}

// sha256Hex(concat(parts) + secureKey): a plain hash with the key appended, not an HMAC.
export function fawrySignature(parts: readonly string[], secureKey: string): Promise<string> {
  return sha256(`${parts.join("")}${secureKey}`);
}

// fawryRefNumber + merchantRefNumber + paymentAmount(2dp) + orderAmount(2dp) + orderStatus + paymentMethod
// + paymentRefrenceNumber ("" if missing), without the key.
export function fawryNotificationSignedString(fields: Readonly<Record<string, unknown>>): string {
  return [
    text(fields.fawryRefNumber),
    text(fields.merchantRefNumber),
    twoDecimals(fields.paymentAmount),
    twoDecimals(fields.orderAmount),
    text(fields.orderStatus),
    text(fields.paymentMethod),
    text(fields.paymentRefrenceNumber),
  ].join("");
}

// Builds a V2 server notification body with its messageSignature, serialized once so the bytes signed are the bytes sent.
export async function signFawryNotification(fields: Readonly<Record<string, unknown>>, secureKey: string): Promise<SignedFawryNotification> {
  const signedString = fawryNotificationSignedString(fields);
  const signature = await fawrySignature([signedString], secureKey);

  return { rawBody: JSON.stringify({ ...fields, messageSignature: signature }), headers: {}, query: {}, signedString, signature };
}
