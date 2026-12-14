import { InvalidArgumentError, sha256 } from "@bawabajs/core";
import { fawryNotificationSignedString, fawrySignature, GATEWAY, signFawryNotification } from "@bawabajs/testing/fawry";
import { describe, expect, it } from "vitest";

const KEY = "test_secure_key_do_not_use";

const PAID = {
  requestId: "c72827d084ea4b88949d91dd2db4996e",
  fawryRefNumber: "9990002222",
  merchantRefNumber: "order_8731",
  customerMobile: "01000000001",
  paymentAmount: 250,
  orderAmount: 250,
  fawryFees: 0,
  orderStatus: "PAID",
  paymentMethod: "PAYATFAWRY",
  paymentRefrenceNumber: "1234567",
};

describe("the Fawry test signer (fawry.md §4, Secondary)", () => {
  it("names its gateway", () => {
    expect(GATEWAY).toBe("fawry");
  });

  it("hashes the parts with the key appended, as plain SHA-256 and not an HMAC", async () => {
    expect(await fawrySignature(["a", "b"], KEY)).toBe(await sha256(`ab${KEY}`));
  });

  it("concatenates the seven signed fields in order, writing amounts with 2 decimals", () => {
    expect(fawryNotificationSignedString(PAID)).toBe("9990002222order_8731250.00250.00PAIDPAYATFAWRY1234567");
    expect(fawryNotificationSignedString({ ...PAID, paymentAmount: 250.5, orderAmount: "99.99" })).toBe("9990002222order_8731250.5099.99PAIDPAYATFAWRY1234567");
  });

  it("signs a missing or null field as an empty string", () => {
    expect(fawryNotificationSignedString({ ...PAID, paymentRefrenceNumber: undefined, paymentAmount: null })).toBe("9990002222order_8731250.00PAIDPAYATFAWRY");
  });

  it.each([-1, 1.005, "1e3", "abc"])("refuses the amount %j", (paymentAmount) => {
    expect(() => fawryNotificationSignedString({ ...PAID, paymentAmount })).toThrow(InvalidArgumentError);
  });

  it("builds the body once, with messageSignature over the signed string", async () => {
    const signed = await signFawryNotification(PAID, KEY);
    const body = JSON.parse(signed.rawBody) as Record<string, unknown>;

    expect(signed.signedString).toBe("9990002222order_8731250.00250.00PAIDPAYATFAWRY1234567");
    expect(signed.signature).toBe(await sha256(`9990002222order_8731250.00250.00PAIDPAYATFAWRY1234567${KEY}`));
    expect(body).toEqual({ ...PAID, messageSignature: signed.signature });
    expect(signed.headers).toEqual({});
    expect(signed.query).toEqual({});
    expect(signed.signedString).not.toContain(KEY);
  });
});
