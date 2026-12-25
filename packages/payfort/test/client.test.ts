import {
  AuthenticationError,
  BadRequestError,
  CapabilityError,
  ConfigError,
  GatewayServerError,
  IdempotencyError,
  InvalidArgumentError,
  MemoryIdempotencyStore,
  OutcomeUnknownError,
  SignatureVerificationError,
} from "@bawabajs/core";
import { PAYFORT_CAPABILITIES, PAYFORT_HOSTS, Payfort, type PayfortConfig } from "@bawabajs/payfort";
import { fakeFetch, jsonResponse, type ScriptedResponse } from "@bawabajs/testing";
import { apsSignature, signApsFeedback } from "@bawabajs/testing/payfort";
import { afterEach, describe, expect, it, vi } from "vitest";

// Hosts, commands and fields come from payfort.md §2–§3 (Verified 17 December 2026); every expected signature comes
// from the independent @bawabajs/testing/payfort signer, whose own tests use APS's worked examples.
const ACCESS_CODE = "test_access_code_do_not_use";
const REQUEST_PHRASE = "test_request_phrase_do_not_use";
const RESPONSE_PHRASE = "test_response_phrase_do_not_use";
const API_URL = "https://sbpaymentservices.payfort.com/FortAPI/paymentApi";

function client(options: Partial<PayfortConfig> = {}, ...script: ScriptedResponse[]) {
  const fake = fakeFetch(...script);
  const store = new MemoryIdempotencyStore();
  const payfort = new Payfort({
    merchantIdentifier: "MERCHANT_TEST",
    accessCode: ACCESS_CODE,
    requestPhrase: REQUEST_PHRASE,
    responsePhrase: RESPONSE_PHRASE,
    shaType: "SHA-256",
    mode: "sandbox",
    allowBeta: true,
    fetch: fake.fetch,
    idempotencyStore: store,
    ...options,
  });

  return { payfort, fake, store };
}

async function signed(fields: Record<string, unknown>, phrase = RESPONSE_PHRASE): Promise<Response> {
  return jsonResponse({ ...fields, signature: await apsSignature(fields, phrase, "SHA-256") });
}

function sentBody(fake: ReturnType<typeof fakeFetch>, index = 0): Record<string, unknown> {
  return JSON.parse(fake.calls[index]?.body ?? "{}") as Record<string, unknown>;
}

async function expectSignedRequest(body: Record<string, unknown>): Promise<void> {
  const { signature, ...rest } = body;

  expect(signature).toBe(await apsSignature(rest, REQUEST_PHRASE, "SHA-256"));
}

const CAPTURE = { merchant_reference: "order_8731", amount: 10000, currency: "AED" };
const CHECKOUT = { command: "PURCHASE", merchant_reference: "order_8731", amount: 10000, currency: "AED", customer_email: "customer@example.com" } as const;

describe("configuration", () => {
  const base = { merchantIdentifier: "M", accessCode: "A", requestPhrase: "R", responsePhrase: "S", shaType: "SHA-256", mode: "sandbox" };

  it.each([
    ["no object", undefined],
    ["no accessCode", { ...base, accessCode: "" }],
    ["no responsePhrase", { ...base, responsePhrase: undefined }],
    ["the same request and response phrase", { ...base, responsePhrase: "R" }],
    ["an HMAC shaType (APS-01)", { ...base, shaType: "HMAC-SHA256" }],
    ["an unknown mode", { ...base, mode: "staging" }],
    ["a language other than en or ar", { ...base, language: "fr" }],
  ])("refuses %s", (_label, config) => {
    expect(() => new Payfort(config as unknown as PayfortConfig)).toThrow(ConfigError);
  });

  describe("in a browser", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("refuses to start, so the phrases never reach a page", () => {
      vi.stubGlobal("document", {});

      expect(() => client()).toThrow(ConfigError);
    });
  });

  it("uses the sandbox and production hosts, or overrides", async () => {
    expect(PAYFORT_HOSTS).toEqual({
      sandbox: { checkout: "https://sbcheckout.payfort.com/FortAPI/paymentPage", api: "https://sbpaymentservices.payfort.com" },
      production: { checkout: "https://checkout.payfort.com/FortAPI/paymentPage", api: "https://paymentservices.payfort.com" },
    });

    const production = client({ mode: "production" }, await signed({ response_code: "04000" }));
    await production.payfort.payments.capture(CAPTURE);
    expect(production.fake.calls[0]?.url).toBe("https://paymentservices.payfort.com/FortAPI/paymentApi");
    expect((await production.payfort.checkout.formFields(CHECKOUT)).action).toBe("https://checkout.payfort.com/FortAPI/paymentPage");

    const override = client({ baseUrl: "https://aps.test", checkoutUrl: "https://aps.test/page" }, await signed({ response_code: "04000" }));
    await override.payfort.payments.capture(CAPTURE);
    expect(override.fake.calls[0]?.url).toBe("https://aps.test/FortAPI/paymentApi");
    expect((await override.payfort.checkout.formFields(CHECKOUT)).action).toBe("https://aps.test/page");
  });

  it("passes the pipeline options through: default headers, timeout and hooks", async () => {
    const events: string[] = [];
    const { payfort, fake } = client(
      {
        headers: { "x-trace": "t1" },
        timeoutMs: 5_000,
        onRequest: (event) => events.push(event.url),
        onResponse: (event) => events.push(String(event.status)),
      },
      await signed({ response_code: "04000" }),
    );

    await payfort.payments.capture(CAPTURE);

    expect(fake.calls[0]?.headers["x-trace"]).toBe("t1");
    expect(events).toEqual([API_URL, "200"]);
  });

  it("never shows the access code or the phrases through JSON, String or Node's inspect", () => {
    const { payfort } = client();
    const inspect = (payfort as unknown as Record<symbol, () => string>)[Symbol.for("nodejs.util.inspect.custom")];
    const values = JSON.stringify(Object.values(payfort));

    expect(JSON.stringify(payfort)).toBe('"Payfort [client]"');
    expect(String(payfort)).toBe("Payfort [client]");
    expect(inspect?.call(payfort)).toBe("Payfort [client]");

    for (const secret of [ACCESS_CODE, REQUEST_PHRASE, RESPONSE_PHRASE]) {
      expect(values).not.toContain(secret);
    }
  });
});

describe("capabilities", () => {
  it("declares every operation beta, and tokenization unsupported", () => {
    expect(PAYFORT_CAPABILITIES).toEqual({
      "checkout.PURCHASE": "beta",
      "checkout.AUTHORIZATION": "beta",
      "payments.capture": "beta",
      "payments.voidAuthorization": "beta",
      "payments.refund": "beta",
      "payments.checkStatus": "beta",
      "webhooks.feedback": "beta",
      tokenization: "unsupported",
    });
    expect(client().payfort.capabilities).toBe(PAYFORT_CAPABILITIES);
  });

  it("refuses every beta operation without allowBeta, before sending anything", async () => {
    const { payfort, fake } = client({ allowBeta: false });

    await expect(payfort.checkout.formFields(CHECKOUT)).rejects.toMatchObject({ code: "capability_beta" });
    await expect(payfort.payments.capture(CAPTURE)).rejects.toMatchObject({ code: "capability_beta" });
    await expect(payfort.payments.voidAuthorization({ fort_id: "1" })).rejects.toMatchObject({ code: "capability_beta" });
    await expect(payfort.payments.refund(CAPTURE)).rejects.toMatchObject({ code: "capability_beta" });
    await expect(payfort.payments.checkStatus({ fort_id: "1" })).rejects.toMatchObject({ code: "capability_beta" });
    expect(fake.calls).toHaveLength(0);
  });

  it.each(["TOKENIZATION", "SDK_TOKEN", undefined])("refuses the checkout command %s, which isn't declared", async (command) => {
    await expect(client().payfort.checkout.formFields({ ...CHECKOUT, command } as never)).rejects.toBeInstanceOf(CapabilityError);
  });
});

describe("checkout.formFields", () => {
  it("builds the signed form for the hosted payment page, without calling APS", async () => {
    const { payfort, fake } = client();
    const form = await payfort.checkout.formFields({ ...CHECKOUT, return_url: "https://shop.test/return", order_description: "" });
    const { signature, ...fields } = form.fields;

    expect(form).toMatchObject({ action: "https://sbcheckout.payfort.com/FortAPI/paymentPage", method: "POST" });
    expect(fields).toEqual({
      command: "PURCHASE",
      merchant_reference: "order_8731",
      amount: "10000",
      currency: "AED",
      customer_email: "customer@example.com",
      return_url: "https://shop.test/return",
      order_description: "",
      access_code: ACCESS_CODE,
      merchant_identifier: "MERCHANT_TEST",
      language: "en",
    });
    expect(signature).toBe(await apsSignature(fields, REQUEST_PHRASE, "SHA-256"));
    expect(fake.calls).toHaveLength(0);
  });

  it("uses AUTHORIZATION, the configured or passed language, and leaves out nulls", async () => {
    const form = await client({ language: "ar" }).payfort.checkout.formFields({ ...CHECKOUT, command: "AUTHORIZATION", customer_name: null });

    expect(form.fields).toMatchObject({ command: "AUTHORIZATION", language: "ar" });
    expect(form.fields).not.toHaveProperty("customer_name");
    expect((await client().payfort.checkout.formFields({ ...CHECKOUT, language: "ar" })).fields.language).toBe("ar");
  });

  it.each([
    ["a card number", { card_number: "4111111111111111" }],
    ["a CVV", { card_security_code: "123" }],
    ["an expiry date", { expiry_date: "2705" }],
    ["an access_code", { access_code: "OTHER" }],
    ["a signature", { Signature: "forged" }],
    ["a merchant_identifier", { merchant_identifier: "OTHER" }],
    ["no customer_email", { customer_email: "" }],
    ["an amount in major units", { amount: 100.5 }],
    ["a negative amount", { amount: -1 }],
    ["an amount string with leading zeros", { amount: "0100" }],
    ["a boolean field", { remember_me: true }],
  ])("refuses %s", async (_label, change) => {
    await expect(client().payfort.checkout.formFields({ ...CHECKOUT, ...change } as never)).rejects.toBeInstanceOf(InvalidArgumentError);
  });

  it("refuses parameters that are not an object", async () => {
    await expect(client().payfort.checkout.formFields(null as never)).rejects.toBeInstanceOf(CapabilityError);
  });
});

describe("payments.capture", () => {
  it("posts the CAPTURE command with the credentials, the default language and the request signature", async () => {
    const response = { command: "CAPTURE", merchant_reference: "order_8731", fort_id: "149295435400084008", response_code: "04000", status: "04" };
    const { payfort, fake } = client({}, await signed(response));
    const result = await payfort.payments.capture({ ...CAPTURE, fort_id: "149295435400084008" });

    expect(result).toMatchObject(response);
    expect(fake.calls[0]).toMatchObject({ url: API_URL, method: "POST" });
    expect(fake.calls[0]?.headers["content-type"]).toContain("application/json");

    const body = sentBody(fake);

    expect(body).toMatchObject({
      ...CAPTURE,
      fort_id: "149295435400084008",
      command: "CAPTURE",
      access_code: ACCESS_CODE,
      merchant_identifier: "MERCHANT_TEST",
      language: "en",
    });
    await expectSignedRequest(body);
  });

  it("accepts fort_id alone and an amount string of digits (APS-09)", async () => {
    const { payfort, fake } = client({}, await signed({ response_code: "04000" }));

    await payfort.payments.capture({ fort_id: "149295435400084008", amount: "10000", currency: "AED" });

    expect(sentBody(fake)).toMatchObject({ fort_id: "149295435400084008", amount: "10000" });
  });

  it.each([
    ["neither merchant_reference nor fort_id", { amount: 10000, currency: "AED" }],
    ["no currency", { merchant_reference: "order_8731", amount: 10000 }],
    ["an amount in major units", { ...CAPTURE, amount: 100.5 }],
    ["a command", { ...CAPTURE, command: "REFUND" }],
    ["a query_command", { ...CAPTURE, QUERY_COMMAND: "CHECK_STATUS" }],
    ["a nested card number", { ...CAPTURE, extra: { cardNumber: "4111111111111111" } }],
  ])("refuses %s before sending anything", async (_label, params) => {
    const { payfort, fake } = client();

    await expect(payfort.payments.capture(params as never)).rejects.toBeInstanceOf(InvalidArgumentError);
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses parameters that are not an object", async () => {
    await expect(client().payfort.payments.capture(null as never)).rejects.toBeInstanceOf(InvalidArgumentError);
  });

  it("gives an unknown outcome reached by fort_id alone that reference to reconcile with", async () => {
    const { payfort } = client({}, jsonResponse({ response_code: "04000" }));

    await expect(payfort.payments.voidAuthorization({ fort_id: "149295435400084008" })).rejects.toMatchObject({ merchantReference: "149295435400084008" });
  });

  it("replays a completed call with the same idempotency key, and refuses the key with other parameters", async () => {
    const { payfort, fake } = client({}, await signed({ response_code: "04000", fort_id: "1" }));
    const first = await payfort.payments.capture(CAPTURE, { idempotencyKey: "capture:order_8731" });

    expect(await payfort.payments.capture(CAPTURE, { idempotencyKey: "capture:order_8731" })).toEqual(first);
    await expect(payfort.payments.capture({ ...CAPTURE, amount: 1 }, { idempotencyKey: "capture:order_8731" })).rejects.toBeInstanceOf(IdempotencyError);
    expect(fake.calls).toHaveLength(1);
  });

  it("never replays one merchant's result to another sharing the same store and key", async () => {
    const store = new MemoryIdempotencyStore();
    const first = client({ idempotencyStore: store }, await signed({ response_code: "04000" }));
    const second = client({ merchantIdentifier: "MERCHANT_OTHER", idempotencyStore: store });

    await first.payfort.payments.capture(CAPTURE, { idempotencyKey: "k" });

    await expect(second.payfort.payments.capture(CAPTURE, { idempotencyKey: "k" })).rejects.toMatchObject({ code: "idempotency_key_reused" });
    expect(second.fake.calls).toHaveLength(0);
  });

  it("keeps the access code out of the idempotency store", async () => {
    const { payfort, store } = client({}, await signed({ response_code: "04000" }));
    const claim = vi.spyOn(store, "claim");

    await payfort.payments.capture(CAPTURE, { idempotencyKey: "k" });

    expect(JSON.stringify(claim.mock.calls)).not.toContain(ACCESS_CODE);
  });
});

describe("the other operations", () => {
  it("voids an authorization with VOID_AUTHORIZATION and no amount", async () => {
    const { payfort, fake } = client({}, await signed({ command: "VOID_AUTHORIZATION", response_code: "08000", status: "04" }));

    await payfort.payments.voidAuthorization({ merchant_reference: "order_8731" });

    const body = sentBody(fake);

    expect(body).toMatchObject({ command: "VOID_AUTHORIZATION", merchant_reference: "order_8731" });
    expect(body).not.toHaveProperty("amount");
    await expectSignedRequest(body);
  });

  it("refunds with REFUND, passing maintenance_reference through as a wire field", async () => {
    const { payfort, fake } = client({}, await signed({ command: "REFUND", response_code: "06000", status: "06" }));

    await payfort.payments.refund({ ...CAPTURE, maintenance_reference: "REF-1" }, { idempotencyKey: "refund:1" });

    const body = sentBody(fake);

    expect(body).toMatchObject({ command: "REFUND", amount: 10000, currency: "AED", maintenance_reference: "REF-1" });
    await expectSignedRequest(body);
  });

  it("checks status with query_command CHECK_STATUS, as a read", async () => {
    const response = { query_command: "CHECK_STATUS", response_code: "12000", status: "20", transaction_status: "14", refunded_amount: "0" };
    const { payfort, fake } = client({}, await signed(response));

    expect(await payfort.payments.checkStatus({ merchant_reference: "order_8731" })).toMatchObject(response);

    const body = sentBody(fake);

    expect(body).toMatchObject({ query_command: "CHECK_STATUS", merchant_reference: "order_8731" });
    expect(body).not.toHaveProperty("command");
    await expectSignedRequest(body);
  });

  it("passes the caller's signal to a read, and refuses a read without a reference", async () => {
    const { payfort, fake } = client();
    const reason = new Error("stop");

    await expect(payfort.payments.checkStatus({ fort_id: "1" }, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    await expect(payfort.payments.checkStatus({})).rejects.toBeInstanceOf(InvalidArgumentError);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("responses (payfort.md §3 and §5)", () => {
  it.each([
    ["05xxx (capture failed)", "05666", BadRequestError],
    ["00008 (signature mismatch)", "00008", AuthenticationError],
    ["00009 (merchant identifier)", "00009", AuthenticationError],
    ["00010 (access code)", "00010", AuthenticationError],
  ])("maps %s to an ApiError that keeps the raw body and the idempotency claim", async (_label, code, errorClass) => {
    const { payfort, store } = client({}, await signed({ response_code: code }));
    const error = await payfort.payments.capture(CAPTURE, { idempotencyKey: "k" }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(errorClass);
    expect(error).toMatchObject({
      gateway: "payfort",
      status: 200,
      raw: { response_code: code },
      message: `payfort returned response_code ${code} for payments.capture`,
    });
    expect(await store.get("k")).toMatchObject({ state: "held" });
  });

  it.each([
    ["15 (uncertain transaction)", "15000"],
    ["19 (pending)", "19000"],
    ["20 (on hold)", "20000"],
    ["777 (no confirmation)", "04777"],
  ])("treats %s on a mutation as an unknown outcome, keeping the claim", async (_label, code) => {
    const { payfort, store } = client({}, await signed({ response_code: code }));
    const error = await payfort.payments.refund(CAPTURE, { idempotencyKey: "k" }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(error).toMatchObject({ operation: "payments.refund", merchantReference: "order_8731" });
    expect((error as Error).cause).toBeInstanceOf(GatewayServerError);
    expect(await store.get("k")).toMatchObject({ state: "held" });
  });

  it.each([
    ["payments.capture", "04777", (aps: Payfort) => aps.payments.capture(CAPTURE, { idempotencyKey: "k" })],
    ["payments.refund", "06777", (aps: Payfort) => aps.payments.refund(CAPTURE, { idempotencyKey: "k" })],
    ["payments.voidAuthorization", "08777", (aps: Payfort) => aps.payments.voidAuthorization({ merchant_reference: "order_8731" }, { idempotencyKey: "k" })],
  ])("treats %s with its success status and message 777 as an unknown outcome, not a success", async (operation, code, call) => {
    const { payfort, store } = client({}, await signed({ response_code: code }));
    const error = await call(payfort).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(error).toMatchObject({ operation, merchantReference: "order_8731" });
    expect((error as Error).cause).toBeInstanceOf(GatewayServerError);
    expect(await store.get("k")).toMatchObject({ state: "held" });
  });

  it("treats the same statuses on a read as a failure", async () => {
    const { payfort } = client({}, await signed({ response_code: "15000" }));

    await expect(payfort.payments.checkStatus({ fort_id: "1" })).rejects.toBeInstanceOf(BadRequestError);
  });

  it.each([
    ["no signature", jsonResponse({ response_code: "04000" })],
    ["a wrong signature", jsonResponse({ response_code: "04000", signature: "0".repeat(64) })],
    ["a signature made with the request phrase", undefined],
    ["a field the recipe can't sign", jsonResponse({ response_code: "04000", extra: true, signature: "0".repeat(64) })],
    ["a body that isn't JSON", new Response("<html>maintenance</html>", { status: 200 })],
  ])("treats a mutation response with %s as an unknown outcome, keeping the claim", async (_label, response) => {
    const scripted = response ?? (await signed({ response_code: "04000" }, REQUEST_PHRASE));
    const { payfort, store } = client({}, scripted);
    const error = await payfort.payments.capture(CAPTURE, { idempotencyKey: "k" }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect((error as Error).cause).toBeInstanceOf(SignatureVerificationError);
    expect(await store.get("k")).toMatchObject({ state: "held" });
  });

  it("refuses a read response whose signature is wrong", async () => {
    const { payfort } = client({}, jsonResponse({ response_code: "12000", signature: "0".repeat(64) }));

    await expect(payfort.payments.checkStatus({ fort_id: "1" })).rejects.toBeInstanceOf(SignatureVerificationError);
  });

  it.each([
    ["missing", {}],
    ["not five digits", { response_code: "4000" }],
  ])("treats a signed response whose response_code is %s as unknown on a mutation and a gateway error on a read", async (_label, fields) => {
    const mutation = client({}, await signed(fields));
    const read = client({}, await signed(fields));
    const error = await mutation.payfort.payments.capture(CAPTURE).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect((error as Error).cause).toBeInstanceOf(GatewayServerError);
    await expect(read.payfort.payments.checkStatus({ fort_id: "1" })).rejects.toBeInstanceOf(GatewayServerError);
  });

  it("verifies an uppercase response signature and SHA-512", async () => {
    const fields = { response_code: "04000" };
    const upper = jsonResponse({ ...fields, signature: (await apsSignature(fields, RESPONSE_PHRASE, "SHA-256")).toUpperCase() });
    const sha512 = jsonResponse({ ...fields, signature: await apsSignature(fields, RESPONSE_PHRASE, "SHA-512") });

    await expect(client({}, upper).payfort.payments.capture(CAPTURE)).resolves.toMatchObject(fields);
    await expect(client({ shaType: "SHA-512" }, sha512).payfort.payments.capture(CAPTURE)).resolves.toMatchObject(fields);
  });
});

describe("request() and webhooks", () => {
  it("sends other calls through the same pipeline, without signing or response checks", async () => {
    const { payfort, fake } = client({}, jsonResponse({ anything: true }));
    const response = await payfort.request({ method: "POST", path: "/FortAPI/paymentApi", kind: "read", operation: "other", json: { a: 1 } });

    expect(response.data).toEqual({ anything: true });
    expect(fake.calls[0]?.url).toBe(API_URL);
  });

  it("binds the feedback verifier and inspector to the response phrase", async () => {
    const { payfort } = client();
    const feedback = await signApsFeedback({ command: "PURCHASE", response_code: "14000", fort_id: "1" }, RESPONSE_PHRASE, "SHA-256");

    expect(await payfort.webhooks.constructFeedback(feedback)).toMatchObject({ command: "PURCHASE" });
    expect(await payfort.webhooks.inspectFeedback(feedback)).toMatchObject({ valid: true });
  });
});
