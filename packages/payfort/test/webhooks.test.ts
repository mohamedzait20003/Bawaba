import { CapabilityError, ConfigError, InvalidArgumentError, SignatureVerificationError } from "@bawabajs/core";
import { APS_COMMANDS, constructFeedback, GATEWAY, inspectFeedback } from "@bawabajs/payfort/webhooks";
import { apsSignature, signApsFeedback } from "@bawabajs/testing/payfort";
import { describe, expect, it } from "vitest";

// Feedback is signed by the independent @bawabajs/testing signer. Whether APS signs feedback with the response
// phrase is Uncertain (payfort.md §4.2, APS-02), so these prove our reading only.
const RESPONSE_PHRASE = "test_response_phrase_do_not_use";
const REQUEST_PHRASE = "test_request_phrase_do_not_use";
const OPTIONS = { responsePhrase: RESPONSE_PHRASE, shaType: "SHA-256", allowBeta: true } as const;

const PURCHASE = {
  command: "PURCHASE",
  access_code: "test_access_code",
  merchant_identifier: "MERCHANT_TEST",
  merchant_reference: "order_8731",
  amount: "10000",
  currency: "AED",
  language: "en",
  customer_email: "customer@example.com",
  fort_id: "149295435400084008",
  payment_option: "VISA",
  response_message: "Success",
  response_code: "14000",
  status: "14",
};

function withBody(rawBody: string) {
  return { rawBody, headers: {}, query: {} };
}

describe("constructFeedback", () => {
  it("exports the gateway and the known commands", () => {
    expect(GATEWAY).toBe("payfort");
    expect(APS_COMMANDS).toEqual(["PURCHASE", "AUTHORIZATION", "CAPTURE", "REFUND", "VOID_AUTHORIZATION"]);
  });

  it("verifies feedback signed with the response phrase, with every field but signature in signed", async () => {
    const signed = await signApsFeedback(PURCHASE, RESPONSE_PHRASE, "SHA-256");
    const feedback = await constructFeedback(signed, OPTIONS);

    expect(feedback.command).toBe("PURCHASE");
    expect(feedback.signed).toEqual(PURCHASE);
    expect(feedback.raw).toEqual({ ...PURCHASE, signature: signed.signature });
  });

  it("verifies SHA-512, an uppercase signature, the same bytes as a Uint8Array, and leaves nulls out of signed", async () => {
    const signed = await signApsFeedback({ ...PURCHASE, token_name: null }, RESPONSE_PHRASE, "SHA-512");
    const body = JSON.parse(signed.rawBody) as Record<string, unknown>;
    const upper = JSON.stringify({ ...body, signature: signed.signature.toUpperCase() });
    const feedback = await constructFeedback({ rawBody: new TextEncoder().encode(upper) }, { ...OPTIONS, shaType: "SHA-512" });

    expect(feedback.signed).not.toHaveProperty("token_name");
  });

  it.each(Object.keys(PURCHASE))("refuses feedback whose %s was changed after signing", async (field) => {
    const signed = await signApsFeedback(PURCHASE, RESPONSE_PHRASE, "SHA-256");
    const body = JSON.parse(signed.rawBody) as Record<string, unknown>;

    await expect(constructFeedback(withBody(JSON.stringify({ ...body, [field]: "changed" })), OPTIONS)).rejects.toBeInstanceOf(SignatureVerificationError);
  });

  it("refuses an added field, because every field is signed", async () => {
    const body = JSON.parse((await signApsFeedback(PURCHASE, RESPONSE_PHRASE, "SHA-256")).rawBody) as Record<string, unknown>;

    await expect(constructFeedback(withBody(JSON.stringify({ ...body, merchant_extra: "x" })), OPTIONS)).rejects.toBeInstanceOf(SignatureVerificationError);
  });

  it("refuses feedback signed with the request phrase instead of the response phrase (payfort.md §10)", async () => {
    await expect(constructFeedback(await signApsFeedback(PURCHASE, REQUEST_PHRASE, "SHA-256"), OPTIONS)).rejects.toBeInstanceOf(SignatureVerificationError);
  });

  it.each([
    ["a missing signature", { ...PURCHASE }],
    ["a wrong signature", { ...PURCHASE, signature: "0".repeat(64) }],
    ["a signature that isn't a string", { ...PURCHASE, signature: 1 }],
    ["an object in a field", { ...PURCHASE, merchant_extra: { a: 1 }, signature: "0".repeat(64) }],
    ["a boolean in a field", { ...PURCHASE, merchant_extra: true, signature: "0".repeat(64) }],
  ])("fails closed on %s", async (_label, body) => {
    await expect(constructFeedback(withBody(JSON.stringify(body)), OPTIONS)).rejects.toBeInstanceOf(SignatureVerificationError);
  });

  it("fails closed on an unknown or missing command, even when validly signed", async () => {
    const { command: _omitted, ...withoutCommand } = PURCHASE;

    await expect(constructFeedback(await signApsFeedback({ ...PURCHASE, command: "TOKENIZATION" }, RESPONSE_PHRASE, "SHA-256"), OPTIONS)).rejects.toThrow(
      "The payfort callback has a missing or unknown event type",
    );
    await expect(constructFeedback(await signApsFeedback(withoutCommand, RESPONSE_PHRASE, "SHA-256"), OPTIONS)).rejects.toBeInstanceOf(
      SignatureVerificationError,
    );
  });

  it("refuses a parsed body", async () => {
    await expect(constructFeedback({ rawBody: PURCHASE as unknown as string }, OPTIONS)).rejects.toBeInstanceOf(InvalidArgumentError);
  });

  it("needs allowBeta, the response phrase and a supported shaType", async () => {
    const signed = await signApsFeedback(PURCHASE, RESPONSE_PHRASE, "SHA-256");

    await expect(constructFeedback(signed, { responsePhrase: RESPONSE_PHRASE, shaType: "SHA-256" })).rejects.toBeInstanceOf(CapabilityError);
    await expect(constructFeedback(signed, { ...OPTIONS, responsePhrase: "" })).rejects.toBeInstanceOf(ConfigError);
    await expect(constructFeedback(signed, { ...OPTIONS, shaType: "HMAC-SHA256" as never })).rejects.toBeInstanceOf(ConfigError);
    await expect(constructFeedback(signed, undefined as never)).rejects.toBeInstanceOf(ConfigError);
  });
});

describe("inspectFeedback", () => {
  it("explains valid feedback with the sorted pairs, without the phrase", async () => {
    const signed = await signApsFeedback({ status: "14", command: "PURCHASE" }, RESPONSE_PHRASE, "SHA-256");

    expect(await inspectFeedback(signed, OPTIONS)).toEqual({
      valid: true,
      reason: "The signature is valid",
      algorithm: "SHA over the sorted name=value pairs, wrapped in the response phrase",
      signedPairs: "command=PURCHASEstatus=14",
      expected: signed.signature,
      received: signed.signature,
    });
  });

  it("shows both signatures for a mismatch", async () => {
    const report = await inspectFeedback(withBody(JSON.stringify({ ...PURCHASE, signature: "0".repeat(64) })), OPTIONS);

    expect(report).toMatchObject({ valid: false, expected: await apsSignature(PURCHASE, RESPONSE_PHRASE, "SHA-256"), received: "0".repeat(64) });
  });

  it.each([
    ["a missing signature", withBody(JSON.stringify(PURCHASE)), "signature is missing or not a string"],
    ["an unsignable field", withBody(JSON.stringify({ ...PURCHASE, extra: true, signature: "0".repeat(64) })), /extra/],
    ["a body that isn't JSON", withBody("not json"), /JSON/],
    ["no request", undefined, /request/],
  ])("explains %s without throwing", async (_label, input, reason) => {
    const report = await inspectFeedback(input, OPTIONS);

    expect(report.valid).toBe(false);
    expect(report.reason).toMatch(reason);
  });

  it("reports a valid signature over an unknown command as invalid", async () => {
    const report = await inspectFeedback(await signApsFeedback({ ...PURCHASE, command: "TOKENIZATION" }, RESPONSE_PHRASE, "SHA-256"), OPTIONS);

    expect(report).toMatchObject({ valid: false, reason: "The signature is valid, but command is missing or unknown" });
  });

  it("reports nothing as valid without allowBeta, and reports bad options instead of throwing", async () => {
    const signed = await signApsFeedback(PURCHASE, RESPONSE_PHRASE, "SHA-256");

    expect(await inspectFeedback(signed, { responsePhrase: RESPONSE_PHRASE, shaType: "SHA-256" })).toMatchObject({
      valid: false,
      reason: "webhooks.feedback is beta: pass allowBeta: true",
    });
    expect(await inspectFeedback(signed, undefined as never)).toMatchObject({ valid: false, reason: "APS feedback needs the responsePhrase" });
  });

  it("never prints the response phrase", async () => {
    const signed = await signApsFeedback({ ...PURCHASE, merchant_reference: RESPONSE_PHRASE }, RESPONSE_PHRASE, "SHA-256");

    expect(JSON.stringify(await inspectFeedback(signed, OPTIONS))).not.toContain(RESPONSE_PHRASE);
  });
});
