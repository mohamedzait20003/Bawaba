import { CapabilityError, ConfigError, InvalidArgumentError, SignatureVerificationError, sha256 } from "@bawabajs/core";
import {
  constructNotification,
  FAWRY_ORDER_STATUSES,
  GATEWAY,
  inspectNotification,
  NOTIFICATION_SIGNED_FIELDS,
  notificationSignedString,
} from "@bawabajs/fawry/webhooks";
import { signFawryNotification } from "@bawabajs/testing/fawry";
import { describe, expect, it } from "vitest";

// Requests are signed by the independent @bawabajs/testing signer (fawry.md §4, Secondary). No notification signed
// by Fawry itself is available (FWY-12), so these prove our reading of the recipe, not Fawry's behaviour.
const KEY = "test_secure_key_do_not_use";
const OPTIONS = { secureKey: KEY, allowBeta: true };

const PAID = {
  requestId: "c72827d084ea4b88949d91dd2db4996e",
  fawryRefNumber: "9990002222",
  merchantRefNumber: "order_8731",
  customerMobile: "01000000001",
  customerMail: "customer@example.com",
  paymentAmount: 250,
  orderAmount: 250,
  fawryFees: 0,
  orderStatus: "PAID",
  paymentMethod: "PAYATFAWRY",
  paymentTime: 1_765_000_000_000,
  paymentRefrenceNumber: "1234567",
};

function withBody(rawBody: string) {
  return { rawBody, headers: {}, query: {} };
}

describe("constructNotification", () => {
  it("exports the gateway and the documented field lists", () => {
    expect(GATEWAY).toBe("fawry");
    expect(NOTIFICATION_SIGNED_FIELDS).toEqual([
      "fawryRefNumber",
      "merchantRefNumber",
      "paymentAmount",
      "orderAmount",
      "orderStatus",
      "paymentMethod",
      "paymentRefrenceNumber",
    ]);
    expect(FAWRY_ORDER_STATUSES).toContain("PARTIAL_REFUNDED");
  });

  it("verifies a V2 notification and keeps only the seven signed fields in signed", async () => {
    const notification = await constructNotification(await signFawryNotification(PAID, KEY), OPTIONS);

    expect(notification.orderStatus).toBe("PAID");
    expect(notification.signed).toEqual({
      fawryRefNumber: "9990002222",
      merchantRefNumber: "order_8731",
      paymentAmount: 250,
      orderAmount: 250,
      orderStatus: "PAID",
      paymentMethod: "PAYATFAWRY",
      paymentRefrenceNumber: "1234567",
    });
    expect(notification.raw).toMatchObject({ customerMobile: "01000000001", fawryFees: 0 });
  });

  it("verifies the same bytes as a Uint8Array, amounts sent as strings, and a missing paymentRefrenceNumber", async () => {
    const { paymentRefrenceNumber: _omitted, ...withoutReference } = PAID;
    const signed = await signFawryNotification({ ...withoutReference, paymentAmount: "99.90", orderAmount: 99.9 }, KEY);

    expect(await constructNotification({ ...signed, rawBody: new TextEncoder().encode(signed.rawBody) }, OPTIONS)).toMatchObject({
      signed: { paymentAmount: "99.90", orderAmount: 99.9 },
    });
  });

  it("signs the amounts with 2 decimals: the JSON carries 250, the signature covers 250.00", () => {
    expect(notificationSignedString(PAID)).toBe("9990002222order_8731250.00250.00PAIDPAYATFAWRY1234567");
  });

  it.each(NOTIFICATION_SIGNED_FIELDS)("refuses a notification whose %s was changed after signing", async (field) => {
    const signed = await signFawryNotification(PAID, KEY);
    const body = JSON.parse(signed.rawBody) as Record<string, unknown>;
    const changed = typeof body[field] === "number" ? 1 : "changed";

    await expect(constructNotification(withBody(JSON.stringify({ ...body, [field]: changed })), OPTIONS)).rejects.toBeInstanceOf(SignatureVerificationError);
  });

  it("can't tell where one signed field ends and the next begins (fawry.md §10: confirm with a status query)", async () => {
    const original = await signFawryNotification(PAID, KEY);
    const body = JSON.parse(original.rawBody) as Record<string, unknown>;
    const shifted = { ...body, fawryRefNumber: "9990002222o", merchantRefNumber: "rder_8731" };

    expect((await constructNotification(withBody(JSON.stringify(shifted)), OPTIONS)).signed).toMatchObject({ merchantRefNumber: "rder_8731" });
  });

  it("accepts a change to an unsigned field, which is why only signed is trusted", async () => {
    const body = JSON.parse((await signFawryNotification(PAID, KEY)).rawBody) as Record<string, unknown>;
    const notification = await constructNotification(withBody(JSON.stringify({ ...body, customerMobile: "01000000002" })), OPTIONS);

    expect(notification.signed).not.toHaveProperty("customerMobile");
  });

  it.each([
    ["a missing signature", { ...PAID }],
    ["a wrong signature", { ...PAID, messageSignature: "0".repeat(64) }],
    ["an HMAC-SHA256 signature instead of the plain hash", { ...PAID, messageSignature: "f".repeat(64) }],
    ["a signature that isn't a string", { ...PAID, messageSignature: 1 }],
    ["an object in a signed field", { ...PAID, fawryRefNumber: { id: 1 }, messageSignature: "0".repeat(64) }],
    ["an unsafe integer in a signed field", { ...PAID, fawryRefNumber: 2 ** 60, messageSignature: "0".repeat(64) }],
    ["an amount with 3 decimals", { ...PAID, paymentAmount: 250.005, messageSignature: "0".repeat(64) }],
    ["an amount with leading zeros", { ...PAID, paymentAmount: "0250", messageSignature: "0".repeat(64) }],
    ["a boolean amount", { ...PAID, paymentAmount: true, messageSignature: "0".repeat(64) }],
  ])("fails closed on %s", async (_label, body) => {
    await expect(constructNotification(withBody(JSON.stringify(body)), OPTIONS)).rejects.toBeInstanceOf(SignatureVerificationError);
  });

  it("refuses a V1 notification (an MD5-length signature) with a clear message", async () => {
    await expect(constructNotification(withBody(JSON.stringify({ ...PAID, messageSignature: "a".repeat(32) })), OPTIONS)).rejects.toThrow(/V1 notification/);
  });

  it("fails closed on an unknown or missing orderStatus, even when validly signed", async () => {
    const { orderStatus: _omitted, ...withoutStatus } = PAID;

    await expect(constructNotification(await signFawryNotification({ ...PAID, orderStatus: "SETTLED" }, KEY), OPTIONS)).rejects.toThrow(
      "The fawry callback has a missing or unknown event type",
    );
    await expect(constructNotification(await signFawryNotification(withoutStatus, KEY), OPTIONS)).rejects.toBeInstanceOf(SignatureVerificationError);
  });

  it("refuses a parsed body and a body that isn't a JSON object", async () => {
    const signed = await signFawryNotification(PAID, KEY);

    await expect(constructNotification({ rawBody: JSON.parse(signed.rawBody) as string }, OPTIONS)).rejects.toBeInstanceOf(InvalidArgumentError);
    await expect(constructNotification(withBody("[1]"), OPTIONS)).rejects.toBeInstanceOf(SignatureVerificationError);
  });

  it("needs allowBeta and the secure key", async () => {
    const signed = await signFawryNotification(PAID, KEY);

    await expect(constructNotification(signed, { secureKey: KEY })).rejects.toBeInstanceOf(CapabilityError);
    await expect(constructNotification(signed, { secureKey: "", allowBeta: true })).rejects.toBeInstanceOf(ConfigError);
    await expect(constructNotification(signed, undefined as never)).rejects.toBeInstanceOf(ConfigError);
  });
});

describe("inspectNotification", () => {
  it("explains a valid notification without the key", async () => {
    const signed = await signFawryNotification(PAID, KEY);
    const report = await inspectNotification(signed, OPTIONS);

    expect(report).toEqual({
      valid: true,
      reason: "The signature is valid",
      algorithm: "SHA-256 over the signed fields with the secure key appended",
      signedString: "9990002222order_8731250.00250.00PAIDPAYATFAWRY1234567",
      expected: signed.signature,
      received: signed.signature,
    });
  });

  it("shows the signed string and both signatures for a mismatch", async () => {
    const report = await inspectNotification(withBody(JSON.stringify({ ...PAID, messageSignature: "0".repeat(64) })), OPTIONS);

    expect(report).toMatchObject({
      valid: false,
      reason: "messageSignature does not match the signed fields",
      expected: await sha256(`9990002222order_8731250.00250.00PAIDPAYATFAWRY1234567${KEY}`),
      received: "0".repeat(64),
    });
  });

  it.each([
    ["a missing signature", withBody(JSON.stringify(PAID)), "messageSignature is missing or not a string"],
    ["a signature that isn't a string", withBody(JSON.stringify({ ...PAID, messageSignature: 1 })), "messageSignature is missing or not a string"],
    ["a V1 notification", withBody(JSON.stringify({ ...PAID, messageSignature: "a".repeat(32) })), /V1 notification/],
    ["an unsignable amount", withBody(JSON.stringify({ ...PAID, paymentAmount: -1, messageSignature: "0".repeat(64) })), /plain decimal/],
    ["a body that isn't JSON", withBody("not json"), /JSON/],
    ["a parsed body", { rawBody: PAID }, /raw/],
    ["no request", undefined, /request/],
  ])("explains %s without throwing", async (_label, input, reason) => {
    const report = await inspectNotification(input, OPTIONS);

    expect(report.valid).toBe(false);
    expect(report.reason).toMatch(reason);
  });

  it("reports a valid signature over an unknown orderStatus as invalid", async () => {
    const report = await inspectNotification(await signFawryNotification({ ...PAID, orderStatus: "SETTLED" }, KEY), OPTIONS);

    expect(report).toMatchObject({ valid: false, reason: "The signature is valid, but orderStatus is missing or unknown" });
  });

  it("reports nothing as valid without allowBeta, as constructNotification refuses it (CLAUDE.md rule 9)", async () => {
    const report = await inspectNotification(await signFawryNotification(PAID, KEY), { secureKey: KEY });

    expect(report).toMatchObject({ valid: false, reason: "webhooks.notification is beta: pass allowBeta: true", expected: undefined });
  });

  it("reports a missing key instead of throwing, and never prints the key", async () => {
    const signed = await signFawryNotification({ ...PAID, merchantRefNumber: KEY }, KEY);

    expect(await inspectNotification(signed, undefined as never)).toMatchObject({ valid: false, reason: "The secureKey is not configured" });
    expect(JSON.stringify(await inspectNotification(signed, OPTIONS))).not.toContain(KEY);
  });
});
