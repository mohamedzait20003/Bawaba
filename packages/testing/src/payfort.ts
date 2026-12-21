import { InvalidArgumentError, sha256, sha512 } from "@bawabajs/core";
import type { TestWebhookRequest } from "./webhook.js";

// An independent Amazon Payment Services signer for tests, written from docs/specifications/gateways/payfort.md §4
// without importing @bawabajs/payfort. Its tests use APS's own worked examples (payfort.md §7).

export const GATEWAY = "payfort";

export type ApsShaType = "SHA-256" | "SHA-512";

export interface SignedApsFeedback extends TestWebhookRequest {
  readonly signedString: string;
  readonly signature: string;
}

type Params = Readonly<Record<string, unknown>>;

// Object keys are unique, so two names are never equal.
function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : 1;
}

function text(name: string, value: unknown): string {
  if (typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value))) {
    return String(value);
  }

  throw new InvalidArgumentError(`The APS test parameter ${name} must be a string or a safe integer`);
}

// {phrase}{name=value…}{phrase}: every parameter but signature, sorted by name (case-sensitive), no separators.
// Empty strings are kept as "name="; nulls (and missing values) are left out.
export function apsSignedString(params: Params, phrase: string): string {
  const pairs = Object.keys(params)
    .filter((name) => name !== "signature" && params[name] !== null && params[name] !== undefined)
    .sort(byCodeUnit)
    .map((name) => `${name}=${text(name, params[name])}`);

  return `${phrase}${pairs.join("")}${phrase}`;
}

export function apsSignature(params: Params, phrase: string, shaType: ApsShaType): Promise<string> {
  const signedString = apsSignedString(params, phrase);

  return shaType === "SHA-512" ? sha512(signedString) : sha256(signedString);
}

// Builds a JSON feedback body signed with the response phrase, serialized once so the bytes signed are the bytes sent.
export async function signApsFeedback(fields: Params, responsePhrase: string, shaType: ApsShaType): Promise<SignedApsFeedback> {
  const signedString = apsSignedString(fields, responsePhrase);
  const signature = await apsSignature(fields, responsePhrase, shaType);

  return { rawBody: JSON.stringify({ ...fields, signature }), headers: {}, query: {}, signedString, signature };
}
