import { fawryNotificationSignedString, fawrySignature } from "@bawabajs/testing/fawry";
import { apsSignature, apsSignedString } from "@bawabajs/testing/payfort";
import type { ScrubbedRequest } from "./scrub.ts";

export const FIXTURE_TEST_SECRET = "test_secret_do_not_use";

export interface ResignedRequest {
  readonly request: ScrubbedRequest;
  readonly signedString: string;
  readonly expectedSignature: string;
}

export type FixtureSigner = (request: ScrubbedRequest, secret: string) => Promise<ResignedRequest>;

// Re-signs a scrubbed callback with the test secret. One entry per gateway, added on that gateway's build day
// from its independent @bawabajs/testing signer. Until then the recorder only writes drafts.
// Replaces only the messageSignature value in the raw text, so every other byte stays as scrubbed.
export async function signFawryFixture(request: ScrubbedRequest, secret: string): Promise<ResignedRequest> {
  const body: unknown = JSON.parse(request.rawBody);
  const previous = typeof body === "object" && body !== null ? (body as Record<string, unknown>).messageSignature : undefined;

  if (typeof previous !== "string" || request.rawBody.split(`"${previous}"`).length !== 2) {
    throw new Error("The Fawry notification has no single messageSignature to replace");
  }

  const signedString = fawryNotificationSignedString(body as Record<string, unknown>);
  const expectedSignature = await fawrySignature([signedString], secret);

  return { request: { ...request, rawBody: request.rawBody.replace(`"${previous}"`, `"${expectedSignature}"`) }, signedString, expectedSignature };
}

// APS feedback: the test secret stands in for the response phrase, with SHA-256 (payfort.md §4.2). The signed
// string is reported without the phrase.
export async function signPayfortFixture(request: ScrubbedRequest, secret: string): Promise<ResignedRequest> {
  const body: unknown = JSON.parse(request.rawBody);
  const previous = typeof body === "object" && body !== null ? (body as Record<string, unknown>).signature : undefined;

  if (typeof previous !== "string" || request.rawBody.split(`"${previous}"`).length !== 2) {
    throw new Error("The APS feedback has no single signature to replace");
  }

  const fields = body as Record<string, unknown>;
  const expectedSignature = await apsSignature(fields, secret, "SHA-256");

  return {
    request: { ...request, rawBody: request.rawBody.replace(`"${previous}"`, `"${expectedSignature}"`) },
    signedString: apsSignedString(fields, ""),
    expectedSignature,
  };
}

export const SIGNERS: Readonly<Record<string, FixtureSigner | undefined>> = { fawry: signFawryFixture, payfort: signPayfortFixture };
