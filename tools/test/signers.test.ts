import { fawrySignature, signFawryNotification } from "@bawabajs/testing/fawry";
import { apsSignature, signApsFeedback } from "@bawabajs/testing/payfort";
import { describe, expect, it } from "vitest";
import { FIXTURE_TEST_SECRET, SIGNERS, signFawryFixture, signPayfortFixture } from "../fixtures/signers.ts";

const PAID = {
  fawryRefNumber: "9990002222",
  merchantRefNumber: "order_8731",
  customerMobile: "+201000000001",
  paymentAmount: 250,
  orderAmount: 250,
  orderStatus: "PAID",
  paymentMethod: "PAYATFAWRY",
};

describe("signFawryFixture", () => {
  it("is registered for fawry", () => {
    expect(SIGNERS.fawry).toBe(signFawryFixture);
  });

  it("re-signs a scrubbed notification with the test secret and changes no other byte", async () => {
    const captured = await signFawryNotification(PAID, "real_key_from_the_sandbox");
    const spaced = { ...captured, rawBody: captured.rawBody.replaceAll(",", ", ") };
    const resigned = await signFawryFixture(spaced, FIXTURE_TEST_SECRET);

    expect(resigned.signedString).toBe("9990002222order_8731250.00250.00PAIDPAYATFAWRY");
    expect(resigned.expectedSignature).toBe(await fawrySignature([resigned.signedString], FIXTURE_TEST_SECRET));
    expect(resigned.request.rawBody).toBe(spaced.rawBody.replace(captured.signature, resigned.expectedSignature));
    expect(resigned.request.headers).toBe(spaced.headers);
  });

  it.each([
    ["no signature", JSON.stringify(PAID)],
    ["a signature that isn't a string", JSON.stringify({ ...PAID, messageSignature: 1 })],
    ["a body that isn't an object", "null"],
    ["a signature value that appears twice", JSON.stringify({ ...PAID, requestId: "abc", messageSignature: "abc" })],
  ])("refuses %s", async (_label, rawBody) => {
    await expect(signFawryFixture({ rawBody, headers: {}, query: {} }, FIXTURE_TEST_SECRET)).rejects.toThrow("no single messageSignature");
  });
});

const PURCHASE = {
  command: "PURCHASE",
  merchant_reference: "order_8731",
  amount: "10000",
  currency: "AED",
  fort_id: "149295435400084008",
  response_code: "14000",
};

describe("signPayfortFixture", () => {
  it("is registered for payfort", () => {
    expect(SIGNERS.payfort).toBe(signPayfortFixture);
  });

  it("re-signs scrubbed feedback with the test secret as the response phrase, and changes no other byte", async () => {
    const captured = await signApsFeedback(PURCHASE, "real_phrase_from_the_sandbox", "SHA-256");
    const spaced = { ...captured, rawBody: captured.rawBody.replaceAll(",", ", ") };
    const resigned = await signPayfortFixture(spaced, FIXTURE_TEST_SECRET);

    expect(resigned.signedString).toBe("amount=10000command=PURCHASEcurrency=AEDfort_id=149295435400084008merchant_reference=order_8731response_code=14000");
    expect(resigned.expectedSignature).toBe(await apsSignature(PURCHASE, FIXTURE_TEST_SECRET, "SHA-256"));
    expect(resigned.request.rawBody).toBe(spaced.rawBody.replace(captured.signature, resigned.expectedSignature));
  });

  it.each([
    ["no signature", JSON.stringify(PURCHASE)],
    ["a signature that isn't a string", JSON.stringify({ ...PURCHASE, signature: 1 })],
    ["a body that isn't an object", "null"],
    ["a signature value that appears twice", JSON.stringify({ ...PURCHASE, merchant_extra: "abc", signature: "abc" })],
  ])("refuses %s", async (_label, rawBody) => {
    await expect(signPayfortFixture({ rawBody, headers: {}, query: {} }, FIXTURE_TEST_SECRET)).rejects.toThrow("no single signature");
  });
});
