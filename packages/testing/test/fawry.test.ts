import { InvalidArgumentError, sha256 } from "@bawabajs/core";
import {
  fawryCancelSignature,
  fawryChargeSignature,
  fawryNotificationSignedString,
  fawryRefundSignature,
  fawrySignature,
  fawryStatusSignature,
  GATEWAY,
  signFawryNotification,
} from "@bawabajs/testing/fawry";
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

  it.each([-1, 1.005, "1e3", "abc", "0250", "007", true, { value: 1 }])("refuses the amount %j", (paymentAmount) => {
    expect(() => fawryNotificationSignedString({ ...PAID, paymentAmount })).toThrow(InvalidArgumentError);
  });

  it.each([true, { id: 1 }, 2 ** 60, 1.5])("refuses %j in a signed field, as the verifier does (fawry.md §4)", (fawryRefNumber) => {
    expect(() => fawryNotificationSignedString({ ...PAID, fawryRefNumber })).toThrow(InvalidArgumentError);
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

describe("the Fawry request signers (fawry.md §3, Secondary)", () => {
  it("charge: merchantCode, merchantRefNum, customerProfileId, paymentMethod, amount(2dp)", async () => {
    const charge = { merchantCode: "MC_TEST", merchantRefNum: "order_8731", customerProfileId: "cust_1", paymentMethod: "PAYATFAWRY", amount: 250 };

    expect(await fawryChargeSignature(charge, KEY)).toBe(await sha256(`MC_TESTorder_8731cust_1PAYATFAWRY250.00${KEY}`));
    expect(await fawryChargeSignature({ ...charge, customerProfileId: null, amount: 99.9 }, KEY)).toBe(await sha256(`MC_TESTorder_8731PAYATFAWRY99.90${KEY}`));
  });

  it("status: merchantCode, merchantRefNumber", async () => {
    expect(await fawryStatusSignature({ merchantCode: "MC_TEST", merchantRefNumber: "order_8731" }, KEY)).toBe(await sha256(`MC_TESTorder_8731${KEY}`));
  });

  it("refund: merchantCode, referenceNumber, refundAmount(2dp), reason", async () => {
    const refund = { merchantCode: "MC_TEST", referenceNumber: "9990002222", refundAmount: 50, reason: "damaged" };

    expect(await fawryRefundSignature(refund, KEY)).toBe(await sha256(`MC_TEST999000222250.00damaged${KEY}`));
    expect(await fawryRefundSignature({ ...refund, reason: undefined }, KEY)).toBe(await sha256(`MC_TEST999000222250.00${KEY}`));
  });

  it("cancel: merchantAccount, orderRefNo, lang", async () => {
    expect(await fawryCancelSignature({ merchantAccount: "MC_TEST", orderRefNo: "9990002222", lang: "ar-eg" }, KEY)).toBe(
      await sha256(`MC_TEST9990002222ar-eg${KEY}`),
    );
    expect(await fawryCancelSignature({ merchantAccount: "MC_TEST", orderRefNo: "9990002222" }, KEY)).toBe(await sha256(`MC_TEST9990002222${KEY}`));
  });
});
