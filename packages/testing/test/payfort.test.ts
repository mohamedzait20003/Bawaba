import { InvalidArgumentError, sha512 } from "@bawabajs/core";
import { apsSignature, apsSignedString, GATEWAY, signApsFeedback } from "@bawabajs/testing/payfort";
import { describe, expect, it } from "vitest";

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

describe("the APS test signer (payfort.md §4)", () => {
  it("names its gateway", () => {
    expect(GATEWAY).toBe("payfort");
  });

  it("reproduces APS's first worked example (SHA-256, phrase PASS)", async () => {
    expect((await apsSignature(VECTOR_1, "PASS", "SHA-256")).toUpperCase()).toBe("94C38AFC7BDAE0114FC8C740EDF12416F22998241CE4B4EA70D5521233A2C882");
  });

  it("reproduces APS's second worked example, whose parameters arrive unsorted", async () => {
    expect((await apsSignature(VECTOR_2, "PASS", "SHA-256")).toUpperCase()).toBe("7EE560CCD621DA61BFC772F2F1B5849BABDA768F5EE36D4DE67EFA88403E4B99");
  });

  it("wraps the sorted pairs with the phrase at both ends, with no separators", () => {
    expect(apsSignedString({ b: "2", a: "1" }, "PASS")).toBe("PASSa=1b=2PASS");
  });

  it("sorts by name case-sensitively, so uppercase names come first", () => {
    expect(apsSignedString({ a: "1", B: "2" }, "P")).toBe("PB=2a=1P");
  });

  it("keeps empty strings as name=, and leaves out nulls, missing values and the signature itself", () => {
    expect(apsSignedString({ a: "", b: null, c: undefined, d: 7, signature: "x" }, "P")).toBe("Pa=d=7P");
  });

  it.each([true, { x: 1 }, [1], 1.5, 2 ** 60])("refuses %j, which the recipe doesn't define", (value) => {
    expect(() => apsSignedString({ a: value }, "P")).toThrow(InvalidArgumentError);
  });

  it("hashes with SHA-512 when asked", async () => {
    expect(await apsSignature({ a: "1" }, "PASS", "SHA-512")).toBe(await sha512("PASSa=1PASS"));
  });

  it("builds a feedback body once, with the signature over every other field", async () => {
    const fields = { command: "PURCHASE", fort_id: "149295435400084008", response_code: "14000", status: "14" };
    const signed = await signApsFeedback(fields, "RESPONSE_PHRASE", "SHA-256");

    expect(signed.signedString).toBe("RESPONSE_PHRASEcommand=PURCHASEfort_id=149295435400084008response_code=14000status=14RESPONSE_PHRASE");
    expect(signed.signature).toBe(await apsSignature(fields, "RESPONSE_PHRASE", "SHA-256"));
    expect(JSON.parse(signed.rawBody)).toEqual({ ...fields, signature: signed.signature });
    expect(signed.headers).toEqual({});
    expect(signed.query).toEqual({});
  });
});
