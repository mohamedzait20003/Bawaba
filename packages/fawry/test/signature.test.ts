import { InvalidArgumentError } from "@bawabajs/core";
import { fawryCancelSignature, fawryChargeSignature, fawryRefundSignature, fawryStatusSignature } from "@bawabajs/testing/fawry";
import { describe, expect, it } from "vitest";
import { cancelSignature, chargeSignature, formatAmount, refundSignature, statusSignature } from "../src/signature.js";

// Expected values come from the independent @bawabajs/testing/fawry signers, written from fawry.md §3 (Secondary).
// Fawry publishes no example signature we could reach (FWY-12), so these prove our reading of the recipe only.
const KEY = "test_secure_key_do_not_use";

describe("formatAmount (fawry.md §3: amounts in signatures have exactly 2 decimals)", () => {
  it.each([
    [250, "250.00"],
    [250.5, "250.50"],
    [0, "0.00"],
    [0.01, "0.01"],
    ["99.99", "99.99"],
    ["7", "7.00"],
    ["0.5", "0.50"],
  ])("writes %j as %s", (amount, expected) => {
    expect(formatAmount(amount)).toBe(expected);
  });

  it.each([1.005, 0.1 + 0.2, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e21, "1.005", "", " 1", "1e3", "0250", "007"])(
    "refuses %j instead of rounding or reinterpreting it",
    (amount) => {
      expect(() => formatAmount(amount)).toThrow(InvalidArgumentError);
    },
  );

  it.each([undefined, null, true, { minor: 1 }])("refuses %j as not a number", (amount) => {
    expect(() => formatAmount(amount, "refundAmount")).toThrow("The Fawry refundAmount must be a finite number");
  });

  it("names the gateway and the field in every amount error", () => {
    expect(() => formatAmount(1.005, "refundAmount")).toThrow(expect.objectContaining({ gateway: "fawry", message: expect.stringContaining("refundAmount") }));
    expect(() => formatAmount("0250")).toThrow(expect.objectContaining({ gateway: "fawry", message: "The Fawry amount must not have leading zeros" }));
  });
});

describe("request signatures (fawry.md §3)", () => {
  const charge = { merchantCode: "MC_TEST", merchantRefNum: "order_8731", customerProfileId: "cust_1", paymentMethod: "PAYATFAWRY", amount: 250 };
  const refund = { merchantCode: "MC_TEST", referenceNumber: "9990002222", refundAmount: 50, reason: "damaged" };

  it("charge: merchantCode, merchantRefNum, customerProfileId, paymentMethod, amount(2dp)", async () => {
    expect(await chargeSignature(charge, KEY)).toBe(await fawryChargeSignature(charge, KEY));
  });

  it("charge: a missing or null customerProfileId signs as an empty string", async () => {
    const { customerProfileId: _omitted, ...withoutProfile } = { ...charge, amount: 99.9 };
    const expected = await fawryChargeSignature(withoutProfile, KEY);

    expect(await chargeSignature(withoutProfile, KEY)).toBe(expected);
    expect(await chargeSignature({ ...withoutProfile, customerProfileId: null }, KEY)).toBe(expected);
  });

  it("status: merchantCode, merchantRefNumber", async () => {
    expect(await statusSignature("MC_TEST", "order_8731", KEY)).toBe(
      await fawryStatusSignature({ merchantCode: "MC_TEST", merchantRefNumber: "order_8731" }, KEY),
    );
  });

  it("refund: merchantCode, referenceNumber, refundAmount(2dp), reason; a missing or null reason signs as an empty string", async () => {
    const { reason: _reason, ...withoutReason } = refund;
    const expectedWithout = await fawryRefundSignature(withoutReason, KEY);

    expect(await refundSignature(refund, KEY)).toBe(await fawryRefundSignature(refund, KEY));
    expect(await refundSignature(withoutReason, KEY)).toBe(expectedWithout);
    expect(await refundSignature({ ...refund, reason: null }, KEY)).toBe(expectedWithout);
  });

  it("cancel: merchantAccount, orderRefNo, lang", async () => {
    const cancel = { merchantAccount: "MC_TEST", orderRefNo: "9990002222", lang: "ar-eg" };

    expect(await cancelSignature(cancel, KEY)).toBe(await fawryCancelSignature(cancel, KEY));
    expect(await cancelSignature({ merchantAccount: "MC_TEST", orderRefNo: "9990002222" }, KEY)).toBe(
      await fawryCancelSignature({ merchantAccount: "MC_TEST", orderRefNo: "9990002222" }, KEY),
    );
  });

  it("refuses an amount that would need rounding before hashing anything", () => {
    expect(() => refundSignature({ ...refund, refundAmount: 1.005 }, KEY)).toThrow(InvalidArgumentError);
  });
});
