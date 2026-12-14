import { InvalidArgumentError, sha256 } from "@bawabajs/core";
import { describe, expect, it } from "vitest";
import { cancelSignature, chargeSignature, formatAmount, refundSignature, statusSignature } from "../src/signature.js";

// Expected values are SHA-256 over the concatenation written out by hand from fawry.md §3 (Secondary).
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
  ])("writes %j as %s", (amount, expected) => {
    expect(formatAmount(amount)).toBe(expected);
  });

  it.each([1.005, 0.1 + 0.2, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e21, "1.005", "", " 1", "1e3"])("refuses %j instead of rounding it", (amount) => {
    expect(() => formatAmount(amount)).toThrow(InvalidArgumentError);
  });
});

describe("request signatures (fawry.md §3)", () => {
  it("charge: merchantCode, merchantRefNum, customerProfileId, paymentMethod, amount(2dp)", async () => {
    const fields = { merchantCode: "MC_TEST", merchantRefNum: "order_8731", customerProfileId: "cust_1", paymentMethod: "PAYATFAWRY", amount: 250 };

    expect(await chargeSignature(fields, KEY)).toBe(await sha256(`MC_TESTorder_8731cust_1PAYATFAWRY250.00${KEY}`));
  });

  it("charge: a missing customerProfileId signs as an empty string", async () => {
    const fields = { merchantCode: "MC_TEST", merchantRefNum: "order_8731", paymentMethod: "PAYATFAWRY", amount: 99.9 };

    expect(await chargeSignature(fields, KEY)).toBe(await sha256(`MC_TESTorder_8731PAYATFAWRY99.90${KEY}`));
  });

  it("status: merchantCode, merchantRefNumber", async () => {
    expect(await statusSignature("MC_TEST", "order_8731", KEY)).toBe(await sha256(`MC_TESTorder_8731${KEY}`));
  });

  it("refund: merchantCode, referenceNumber, refundAmount(2dp), reason", async () => {
    const fields = { merchantCode: "MC_TEST", referenceNumber: "9990002222", refundAmount: 50, reason: "damaged" };

    expect(await refundSignature(fields, KEY)).toBe(await sha256(`MC_TEST999000222250.00damaged${KEY}`));
    const { reason: _reason, ...withoutReason } = fields;

    expect(await refundSignature(withoutReason, KEY)).toBe(await sha256(`MC_TEST999000222250.00${KEY}`));
  });

  it("cancel: merchantAccount, orderRefNo, lang", async () => {
    const fields = { merchantAccount: "MC_TEST", orderRefNo: "9990002222", lang: "ar-eg" };

    expect(await cancelSignature(fields, KEY)).toBe(await sha256(`MC_TEST9990002222ar-eg${KEY}`));
    expect(await cancelSignature({ merchantAccount: "MC_TEST", orderRefNo: "9990002222" }, KEY)).toBe(await sha256(`MC_TEST9990002222${KEY}`));
  });

  it("refuses an amount that would need rounding before hashing anything", () => {
    expect(() => refundSignature({ merchantCode: "MC_TEST", referenceNumber: "1", refundAmount: 1.005 }, KEY)).toThrow(InvalidArgumentError);
  });
});
