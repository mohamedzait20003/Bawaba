import { fawrySignature, signFawryNotification } from "@bawabajs/testing/fawry";
import { describe, expect, it } from "vitest";
import { FIXTURE_TEST_SECRET, SIGNERS, signFawryFixture } from "../fixtures/signers.ts";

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
