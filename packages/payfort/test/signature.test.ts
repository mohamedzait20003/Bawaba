import { InvalidArgumentError } from "@bawabajs/core";
import { apsSignature } from "@bawabajs/testing/payfort";
import { describe, expect, it } from "vitest";
import { computeSignature, signedString } from "../src/signature.js";

// Vectors 1 and 2 are APS's own worked examples (payfort.md §7, docs.payfort.com, read 17 December 2026).
const VECTOR_1 = {
  access_code: "SILgpo7pWbmzuURp2qri",
  amount: "1000",
  command: "PURCHASE",
  currency: "USD",
  customer_email: "test@gmail.com",
  language: "en",
  merchant_identifier: "MxvOupuG",
  merchant_reference: "Test010",
};

const VECTOR_2 = {
  service_command: "TOKENIZATION",
  language: "en",
  merchant_identifier: "MxvOupuG",
  access_code: "SILgpo7pWbmzuURp2qri",
  merchant_reference: "MyReference0001",
};

describe("the request signature (payfort.md §4.1)", () => {
  it("reproduces APS's first worked example (SHA-256, phrase PASS)", async () => {
    expect((await computeSignature(VECTOR_1, "PASS", "SHA-256")).toUpperCase()).toBe("94C38AFC7BDAE0114FC8C740EDF12416F22998241CE4B4EA70D5521233A2C882");
  });

  it("reproduces APS's second worked example, whose parameters arrive unsorted", async () => {
    expect((await computeSignature(VECTOR_2, "PASS", "SHA-256")).toUpperCase()).toBe("7EE560CCD621DA61BFC772F2F1B5849BABDA768F5EE36D4DE67EFA88403E4B99");
  });

  it("signs a number as its digits, as APS's string amount does", async () => {
    expect(await computeSignature({ ...VECTOR_1, amount: 1000 }, "PASS", "SHA-256")).toBe(await computeSignature(VECTOR_1, "PASS", "SHA-256"));
  });

  it("sends lowercase hex (APS-08)", async () => {
    expect(await computeSignature(VECTOR_1, "PASS", "SHA-256")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("matches the independent testing signer for SHA-512, which has no APS vector", async () => {
    const signature = await computeSignature(VECTOR_1, "PASS", "SHA-512");

    expect(signature).toBe(await apsSignature(VECTOR_1, "PASS", "SHA-512"));
    expect(signature).toHaveLength(128);
  });

  it("keeps empty strings as name=, leaves out nulls, missing values and signature, and sorts case-sensitively", () => {
    expect(signedString({ b: "", a: null, c: undefined, B: 1, signature: "x" }, "P")).toBe("PB=1b=P");
  });

  it.each([true, { x: 1 }, [1], 1.5, 2 ** 60, Number.NaN])("refuses %j, which the recipe doesn't define", (value) => {
    expect(() => signedString({ amount: value }, "P")).toThrow(InvalidArgumentError);
    expect(() => signedString({ amount: value }, "P")).toThrow(expect.objectContaining({ gateway: "payfort", message: expect.stringContaining("amount") }));
  });
});
