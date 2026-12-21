import { InvalidArgumentError, sha256, sha512 } from "@bawabajs/core";
import { type ApsShaType, GATEWAY } from "./constants.js";

// Object keys are unique, so two names are never equal.
function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : 1;
}

function signedValue(name: string, value: unknown): string {
  if (typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value))) {
    return String(value);
  }

  throw new InvalidArgumentError(`The APS parameter ${name} must be a string or a safe integer to be signed`, { gateway: GATEWAY });
}

// payfort.md §4.1: every parameter but signature, sorted by name (case-sensitive), as name=value with no separators,
// wrapped in the phrase at both ends. Empty strings are kept as "name="; nulls and missing values are left out.
export function signedString(params: Readonly<Record<string, unknown>>, phrase: string): string {
  const pairs = Object.keys(params)
    .filter((name) => name !== "signature" && params[name] !== null && params[name] !== undefined)
    .sort(byCodeUnit)
    .map((name) => `${name}=${signedValue(name, params[name])}`);

  return `${phrase}${pairs.join("")}${phrase}`;
}

// Lowercase hex (APS-08). Verified for SHA-256 against APS's worked examples; SHA-512 has no vector.
export function computeSignature(params: Readonly<Record<string, unknown>>, phrase: string, shaType: ApsShaType): Promise<string> {
  const text = signedString(params, phrase);

  return shaType === "SHA-512" ? sha512(text) : sha256(text);
}
