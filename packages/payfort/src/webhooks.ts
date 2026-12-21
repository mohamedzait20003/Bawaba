import {
  assertCapability,
  ConfigError,
  normalizeWebhookRequest,
  parseJsonObject,
  type RawWebhookRequest,
  Redactor,
  requireEventType,
  safeEqualHex,
  verifyWebhook,
} from "@bawabajs/core";
import { APS_SHA_TYPES, type ApsShaType, GATEWAY, PAYFORT_CAPABILITIES } from "./constants.js";
import { computeSignature, signedString } from "./signature.js";

export { GATEWAY } from "./constants.js";

export type ApsCommand = "PURCHASE" | "AUTHORIZATION" | "CAPTURE" | "REFUND" | "VOID_AUTHORIZATION";

export const APS_COMMANDS: readonly ApsCommand[] = Object.freeze(["PURCHASE", "AUTHORIZATION", "CAPTURE", "REFUND", "VOID_AUTHORIZATION"] as const);

export const FEEDBACK_ALGORITHM = "SHA over the sorted name=value pairs, wrapped in the response phrase";

export interface PayfortFeedbackOptions {
  readonly responsePhrase: string;
  readonly shaType: ApsShaType;
  readonly allowBeta?: boolean;
}

export interface PayfortFeedback {
  readonly command: ApsCommand;
  // Every received field except signature and nulls: the response phrase signs them all (payfort.md §4.2, APS-02).
  readonly signed: Readonly<Record<string, unknown>>;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface PayfortFeedbackReport {
  readonly valid: boolean;
  readonly reason: string;
  readonly algorithm: string;
  // The sorted name=value pairs, without the phrase.
  readonly signedPairs: string | undefined;
  readonly expected: string | undefined;
  readonly received: string | undefined;
}

function assertOptions(options: PayfortFeedbackOptions): void {
  if (typeof options?.responsePhrase !== "string" || options.responsePhrase === "") {
    throw new ConfigError("APS feedback needs the responsePhrase", { gateway: GATEWAY });
  }

  if (!APS_SHA_TYPES.includes(options.shaType)) {
    throw new ConfigError('The APS shaType must be "SHA-256" or "SHA-512"', { gateway: GATEWAY });
  }
}

function signedFields(body: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const signed: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  for (const [name, value] of Object.entries(body)) {
    if (name !== "signature" && value !== null) {
      signed[name] = value;
    }
  }

  return signed;
}

async function verifyBody(body: Readonly<Record<string, unknown>>, options: PayfortFeedbackOptions): Promise<boolean> {
  return safeEqualHex(await computeSignature(body, options.responsePhrase, options.shaType), body.signature);
}

// Verifies the signature over the raw body before anything else, then requires a known command (fail closed).
export async function constructFeedback(input: RawWebhookRequest, options: PayfortFeedbackOptions): Promise<PayfortFeedback> {
  assertOptions(options);
  assertCapability(PAYFORT_CAPABILITIES, "webhooks.feedback", { allowBeta: options.allowBeta === true, gateway: GATEWAY });

  return verifyWebhook(input, {
    gateway: GATEWAY,
    verify: (request) => verifyBody(parseJsonObject(request.body), options),
    parse: (request) => {
      const raw = parseJsonObject(request.body);
      const command = requireEventType(raw.command, APS_COMMANDS, GATEWAY);

      return { command, signed: signedFields(raw), raw };
    },
  });
}

function report(valid: boolean, reason: string, details: Partial<Omit<PayfortFeedbackReport, "valid" | "reason" | "algorithm">> = {}): PayfortFeedbackReport {
  return { valid, reason, algorithm: FEEDBACK_ALGORITHM, signedPairs: details.signedPairs, expected: details.expected, received: details.received };
}

async function explain(input: unknown, options: PayfortFeedbackOptions): Promise<PayfortFeedbackReport> {
  let body: Readonly<Record<string, unknown>>;

  try {
    body = parseJsonObject(normalizeWebhookRequest(input).body);
  } catch (error) {
    return report(false, (error as Error).message);
  }

  const received = typeof body.signature === "string" ? body.signature : undefined;

  if (received === undefined) {
    return report(false, "signature is missing or not a string");
  }

  let expected: string;
  let signedPairs: string;

  try {
    expected = await computeSignature(body, options.responsePhrase, options.shaType);
    signedPairs = signedString(body, "");
  } catch (error) {
    return report(false, (error as Error).message, { received });
  }

  if (!safeEqualHex(expected, received)) {
    return report(false, "signature does not match the other fields with the response phrase", { signedPairs, expected, received });
  }

  if (!(APS_COMMANDS as readonly unknown[]).includes(body.command)) {
    return report(false, "The signature is valid, but command is missing or unknown", { signedPairs, expected, received });
  }

  return report(true, "The signature is valid", { signedPairs, expected, received });
}

// Explains a verification result for debugging. It never throws, never includes the phrase, and reports nothing
// as valid until the caller opts in to the beta recipe.
export async function inspectFeedback(input: unknown, options: PayfortFeedbackOptions): Promise<PayfortFeedbackReport> {
  try {
    assertOptions(options);
  } catch (error) {
    return report(false, (error as Error).message);
  }

  if (options.allowBeta !== true) {
    return report(false, "webhooks.feedback is beta: pass allowBeta: true");
  }

  const result = await explain(input, options);

  return new Redactor([options.responsePhrase]).redactValue(result) as PayfortFeedbackReport;
}
