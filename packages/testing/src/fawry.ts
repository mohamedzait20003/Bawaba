import { InvalidArgumentError, sha256 } from "@bawabajs/core";
import type { TestWebhookRequest } from "./webhook.js";

// An independent Fawry signer for tests, written from docs/specifications/gateways/fawry.md §3 and §4 without importing
// @bawabajs/fawry, so a misreading of the recipe in one doesn't hide in the other. Fawry's portal is unreachable,
// so the recipes are Secondary (FWY-03, FWY-12): a test that passes here proves our reading, not Fawry's behaviour.

export const GATEWAY = "fawry";

export interface SignedFawryNotification extends TestWebhookRequest {
  readonly signedString: string;
  readonly signature: string;
}

type Fields = Readonly<Record<string, unknown>>;

// A non-negative decimal with at most 2 places and no leading zeros ("0250" is refused, as in the client).
const AMOUNT = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/;

// fawry.md §4: missing or null signs as "", strings as given, numbers only as safe integers; anything else fails.
function text(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }

  if (typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value))) {
    return String(value);
  }

  throw new InvalidArgumentError("A Fawry test field must be a string, a safe integer, null or missing");
}

function twoDecimals(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }

  const match = typeof value === "number" || typeof value === "string" ? AMOUNT.exec(String(value)) : null;

  if (match === null) {
    throw new InvalidArgumentError("A Fawry test amount must be a non-negative number with at most 2 decimals and no leading zeros");
  }

  return `${match[1]}.${(match[2] ?? "").padEnd(2, "0")}`;
}

// sha256Hex(concat(parts) + secureKey): a plain hash with the key appended, not an HMAC.
export function fawrySignature(parts: readonly string[], secureKey: string): Promise<string> {
  return sha256(`${parts.join("")}${secureKey}`);
}

// merchantCode + merchantRefNum + customerProfileId + paymentMethod + amount(2dp)
export function fawryChargeSignature(fields: Fields, secureKey: string): Promise<string> {
  const parts = [
    text(fields.merchantCode),
    text(fields.merchantRefNum),
    text(fields.customerProfileId),
    text(fields.paymentMethod),
    twoDecimals(fields.amount),
  ];

  return fawrySignature(parts, secureKey);
}

// merchantCode + merchantRefNumber
export function fawryStatusSignature(fields: Fields, secureKey: string): Promise<string> {
  return fawrySignature([text(fields.merchantCode), text(fields.merchantRefNumber)], secureKey);
}

// merchantCode + referenceNumber + refundAmount(2dp) + reason
export function fawryRefundSignature(fields: Fields, secureKey: string): Promise<string> {
  return fawrySignature([text(fields.merchantCode), text(fields.referenceNumber), twoDecimals(fields.refundAmount), text(fields.reason)], secureKey);
}

// merchantAccount + orderRefNo + lang
export function fawryCancelSignature(fields: Fields, secureKey: string): Promise<string> {
  return fawrySignature([text(fields.merchantAccount), text(fields.orderRefNo), text(fields.lang)], secureKey);
}

// fawryRefNumber + merchantRefNumber + paymentAmount(2dp) + orderAmount(2dp) + orderStatus + paymentMethod
// + paymentRefrenceNumber ("" if missing), without the key.
export function fawryNotificationSignedString(fields: Fields): string {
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
export async function signFawryNotification(fields: Fields, secureKey: string): Promise<SignedFawryNotification> {
  const signedString = fawryNotificationSignedString(fields);
  const signature = await fawrySignature([signedString], secureKey);

  return { rawBody: JSON.stringify({ ...fields, messageSignature: signature }), headers: {}, query: {}, signedString, signature };
}
