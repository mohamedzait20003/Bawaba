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
} from "@bawabajs/core";
import { FAWRY_CAPABILITIES, FAWRY_HOSTS, Fawry, type FawryConfig } from "@bawabajs/fawry";
import { fakeFetch, jsonResponse, type ScriptedResponse } from "@bawabajs/testing";
import { fawryCancelSignature, fawryChargeSignature, fawryRefundSignature, fawryStatusSignature, signFawryNotification } from "@bawabajs/testing/fawry";
import { afterEach, describe, expect, it } from "vitest";

// Paths, fields and recipes come from fawry.md §3 (Secondary); the expected signatures come from the independent
// @bawabajs/testing/fawry signers.
const KEY = "test_secure_key_do_not_use";
const CHARGE_URL = "https://atfawry.fawrystaging.com/ECommerceWeb/Fawry/payments/charge";
const OK = { statusCode: 200, statusDescription: "Operation done successfully" };

function client(options: Partial<FawryConfig> = {}, ...script: ScriptedResponse[]) {
  const fake = fakeFetch(...script);
  const store = new MemoryIdempotencyStore();
  const fawry = new Fawry({
    merchantCode: "MC_TEST",
    secureKey: KEY,
    mode: "staging",
    allowBeta: true,
    fetch: fake.fetch,
    idempotencyStore: store,
    ...options,
  });

  return { fawry, fake, store };
}

const CHARGE = { merchantRefNum: "order_8731", paymentMethod: "PAYATFAWRY", amount: 250, customerProfileId: "cust_1", description: "Order 8731" };

function sentBody(fake: ReturnType<typeof fakeFetch>, index = 0): Record<string, unknown> {
  return JSON.parse(fake.calls[index]?.body ?? "{}") as Record<string, unknown>;
}

describe("configuration", () => {
  it.each([
    ["no object", undefined],
    ["no merchantCode", { secureKey: KEY, mode: "staging" }],
    ["an empty secureKey", { merchantCode: "MC_TEST", secureKey: "", mode: "staging" }],
    ["an unknown mode", { merchantCode: "MC_TEST", secureKey: KEY, mode: "live" }],
    ["an empty language", { merchantCode: "MC_TEST", secureKey: KEY, mode: "staging", language: "" }],
  ])("refuses %s", (_label, config) => {
    expect(() => new Fawry(config as unknown as FawryConfig)).toThrow(ConfigError);
  });

  describe("in a browser", () => {
    afterEach(() => {
      delete (globalThis as { document?: unknown }).document;
    });

    it("refuses to start, so the secure key never reaches a page", () => {
      (globalThis as { document?: unknown }).document = {};

      expect(() => new Fawry({ merchantCode: "MC_TEST", secureKey: KEY, mode: "staging" })).toThrow(ConfigError);
    });
  });

  it("uses the staging and production hosts, or an override", async () => {
    expect(FAWRY_HOSTS).toEqual({ staging: "https://atfawry.fawrystaging.com", production: "https://www.atfawry.com" });

    const production = client({ mode: "production" }, jsonResponse(OK));
    await production.fawry.charges.create(CHARGE);
    expect(production.fake.calls[0]?.url).toBe("https://www.atfawry.com/ECommerceWeb/Fawry/payments/charge");

    const override = client({ baseUrl: "https://fawry.test" }, jsonResponse(OK));
    await override.fawry.charges.create(CHARGE);
    expect(override.fake.calls[0]?.url).toBe("https://fawry.test/ECommerceWeb/Fawry/payments/charge");
  });

  it("passes the pipeline options through: default headers, timeout and hooks", async () => {
    const events: string[] = [];
    const { fawry, fake } = client(
      {
        headers: { "x-trace": "t1" },
        timeoutMs: 5_000,
        onRequest: (event) => events.push(event.url),
        onResponse: (event) => events.push(String(event.status)),
      },
      jsonResponse(OK),
    );

    await fawry.charges.create(CHARGE);

    expect(fake.calls[0]?.headers["x-trace"]).toBe("t1");
    expect(events).toEqual([CHARGE_URL, "200"]);
  });

  it("never shows the secure key through JSON, String or Node's inspect", () => {
    const { fawry } = client();
    const inspect = (fawry as unknown as Record<symbol, () => string>)[Symbol.for("nodejs.util.inspect.custom")];

    expect(JSON.stringify(fawry)).toBe('"Fawry [client]"');
    expect(String(fawry)).toBe("Fawry [client]");
    expect(inspect?.call(fawry)).toBe("Fawry [client]");
    expect(Object.values(fawry).some((value) => JSON.stringify(value)?.includes(KEY))).toBe(false);
  });
});

describe("capabilities", () => {
  it("declares every operation beta, and capture and hosted checkout unsupported", () => {
    expect(FAWRY_CAPABILITIES).toEqual({
      "charges.create": "beta",
      "payments.status": "beta",
      "refunds.create": "beta",
      "orders.cancelUnpaid": "beta",
      "webhooks.notification": "beta",
      "paymentMethod.PAYATFAWRY": "beta",
      "checkout.init": "unsupported",
      capture: "unsupported",
    });
    expect(client().fawry.capabilities).toBe(FAWRY_CAPABILITIES);
  });

  it("refuses every beta operation without allowBeta, before sending anything", async () => {
    const { fawry, fake } = client({ allowBeta: false });

    await expect(fawry.charges.create(CHARGE)).rejects.toMatchObject({ code: "capability_beta" });
    await expect(fawry.payments.status("order_8731")).rejects.toMatchObject({ code: "capability_beta" });
    await expect(fawry.refunds.create({ referenceNumber: "9990002222", refundAmount: 50 })).rejects.toMatchObject({ code: "capability_beta" });
    await expect(fawry.orders.cancelUnpaid({ orderRefNo: "9990002222" })).rejects.toMatchObject({ code: "capability_beta" });
    expect(fake.calls).toHaveLength(0);
  });

  it.each(["CARD", "MWALLET", "VALU"])("refuses the %s payment method even with allowBeta (FWY-08)", async (paymentMethod) => {
    const { fawry, fake } = client();

    await expect(fawry.charges.create({ ...CHARGE, paymentMethod })).rejects.toMatchObject({ code: "capability_unsupported" });
    await expect(fawry.charges.create({ ...CHARGE, paymentMethod })).rejects.toBeInstanceOf(CapabilityError);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("charges.create", () => {
  it("posts the charge with merchantCode, the configured language and the §3 signature", async () => {
    const response = { ...OK, type: "ChargeResponse", referenceNumber: "9990002222", merchantRefNumber: "order_8731", orderStatus: "UNPAID" };
    const { fawry, fake } = client({ language: "ar-eg" }, jsonResponse(response));

    expect(await fawry.charges.create(CHARGE)).toEqual(response);
    expect(fake.calls[0]).toMatchObject({ url: CHARGE_URL, method: "POST" });
    expect(fake.calls[0]?.headers["content-type"]).toContain("application/json");
    expect(sentBody(fake)).toEqual({
      ...CHARGE,
      merchantCode: "MC_TEST",
      language: "ar-eg",
      signature: await fawryChargeSignature({ ...CHARGE, merchantCode: "MC_TEST" }, KEY),
    });
  });

  it("keeps the caller's language and any field it doesn't know, and sends no language when none is set", async () => {
    const { fawry, fake } = client({}, jsonResponse(OK), jsonResponse(OK));

    await fawry.charges.create({ ...CHARGE, language: "en-gb", paymentExpiry: 1_767_225_600_000 });
    await fawry.charges.create(CHARGE);

    expect(sentBody(fake, 0)).toMatchObject({ language: "en-gb", paymentExpiry: 1_767_225_600_000 });
    expect(sentBody(fake, 1)).not.toHaveProperty("language");
  });

  it.each([
    ["a card number", { cardNumber: "4111111111111111" }],
    ["a CVV", { cvv: "123" }],
    ["a PAN", { PAN: "4111111111111111" }],
    ["a card PAN in camel case", { cardPan: "4111111111111111" }],
    ["a nested card object", { card: { number: "4111111111111111", cvv: "123" } }],
    ["a card number inside chargeItems", { chargeItems: [{ itemId: "1", price: 250, quantity: 1, cardNumber: "4111111111111111" }] }],
    ["a CVV deep inside an array", { extra: [[{ meta: { CVC: "123" } }]] }],
    ["a merchantCode", { merchantCode: "OTHER" }],
    ["a merchantCode spelled another way", { MerchantCode: "OTHER" }],
    ["a signature", { signature: "forged" }],
    ["a signature spelled another way", { SIGNATURE: "forged" }],
    ["a null amount", { amount: null as unknown as number }],
    ["no merchantRefNum", { merchantRefNum: "" }],
    ["an amount that needs rounding", { amount: 250.005 }],
    ["a negative amount", { amount: -1 }],
  ])("refuses %s before sending anything", async (_label, change) => {
    const { fawry, fake } = client();

    await expect(fawry.charges.create({ ...CHARGE, ...change })).rejects.toBeInstanceOf(InvalidArgumentError);
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses parameters that are not an object", async () => {
    await expect(client().fawry.charges.create(null as never)).rejects.toBeInstanceOf(InvalidArgumentError);
  });

  it("sends words that only contain pan, and survives a value that refers to itself", async () => {
    const { fawry, fake } = client({}, jsonResponse(OK));
    const meta: Record<string, unknown> = { company: "Acme", expansion: true };
    meta.self = meta;

    await expect(fawry.charges.create({ ...CHARGE, meta })).rejects.toThrow(/cycle|circular/i);
    expect(fake.calls).toHaveLength(0);

    delete meta.self;
    await fawry.charges.create({ ...CHARGE, meta, panel: "a" });
    expect(sentBody(fake)).toMatchObject({ meta: { company: "Acme" }, panel: "a" });
  });

  it("signs a null customerProfileId as an empty string, as Fawry receives null", async () => {
    const { fawry, fake } = client({}, jsonResponse(OK));

    await fawry.charges.create({ ...CHARGE, customerProfileId: null });

    const { customerProfileId: _omitted, ...withoutProfile } = CHARGE;
    expect(sentBody(fake).signature).toBe(await fawryChargeSignature({ ...withoutProfile, merchantCode: "MC_TEST" }, KEY));
  });

  it("never replays one merchant's result to another sharing the same store and key", async () => {
    const store = new MemoryIdempotencyStore();
    const first = client({ idempotencyStore: store }, jsonResponse({ ...OK, referenceNumber: "1" }));
    const second = client({ merchantCode: "MC_OTHER", idempotencyStore: store }, jsonResponse({ ...OK, referenceNumber: "2" }));

    await first.fawry.charges.create(CHARGE, { idempotencyKey: "charge:order_8731" });

    await expect(second.fawry.charges.create(CHARGE, { idempotencyKey: "charge:order_8731" })).rejects.toMatchObject({ code: "idempotency_key_reused" });
    expect(second.fake.calls).toHaveLength(0);
  });

  it("replays a completed call with the same idempotency key, without calling Fawry again", async () => {
    const { fawry, fake } = client({}, jsonResponse({ ...OK, referenceNumber: "9990002222" }));
    const first = await fawry.charges.create(CHARGE, { idempotencyKey: "charge:order_8731" });

    expect(await fawry.charges.create(CHARGE, { idempotencyKey: "charge:order_8731" })).toEqual(first);
    await expect(fawry.charges.create({ ...CHARGE, amount: 1 }, { idempotencyKey: "charge:order_8731" })).rejects.toBeInstanceOf(IdempotencyError);
    expect(fake.calls).toHaveLength(1);
  });

  it("sends nothing and claims nothing when the signal is already aborted", async () => {
    const { fawry, fake, store } = client();

    await expect(fawry.charges.create(CHARGE, { idempotencyKey: "k", signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fake.calls).toHaveLength(0);
    expect(await store.get("k")).toBeUndefined();
  });
});

describe("failures inside an HTTP 200 (fawry.md §3)", () => {
  it.each([
    ["9946 (duplicate reference)", { statusCode: 9946, statusDescription: "Duplicate" }, BadRequestError],
    ["9901 (authentication)", { statusCode: 9901 }, AuthenticationError],
    ["9919 (signature)", { statusCode: "9919" }, AuthenticationError],
  ])("maps %s to an ApiError that keeps the raw body and the idempotency claim", async (_label, body, errorClass) => {
    const { fawry, store } = client({}, jsonResponse(body));
    const error = await fawry.charges.create(CHARGE, { idempotencyKey: "k" }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(errorClass);
    expect(error).toMatchObject({ gateway: "fawry", status: 200, raw: body });
    expect(await store.get("k")).toMatchObject({ state: "held" });
  });

  it("keeps the body's text out of the message: only a short numeric code is shown", async () => {
    const { fawry } = client({}, jsonResponse({ statusCode: 9946 }), jsonResponse({ statusCode: "customer 01000000001 is blocked" }));

    await expect(fawry.charges.create(CHARGE)).rejects.toThrow("fawry returned statusCode 9946 for charges.create");

    const error = (await fawry.charges.create(CHARGE).catch((thrown: unknown) => thrown)) as BadRequestError;
    expect(error.message).toBe("fawry returned an unexpected statusCode for charges.create");
    expect(error.raw).toEqual({ statusCode: "customer 01000000001 is blocked" });
  });

  it.each([
    ["refunds.create", "9990002222", (fawry: Fawry) => fawry.refunds.create({ referenceNumber: "9990002222", refundAmount: 50 })],
    ["orders.cancelUnpaid", "9990003333", (fawry: Fawry) => fawry.orders.cancelUnpaid({ orderRefNo: "9990003333" })],
  ])("gives %s's unknown outcome the reference to reconcile with", async (operation, reference, call) => {
    const { fawry } = client({}, jsonResponse({ referenceNumber: reference }));

    await expect(call(fawry)).rejects.toMatchObject({ name: "OutcomeUnknownError", operation, merchantReference: reference });
  });

  it("accepts statusCode 200 as a number or a string", async () => {
    const { fawry } = client({}, jsonResponse({ statusCode: "200" }));

    expect(await fawry.charges.create(CHARGE)).toEqual({ statusCode: "200" });
  });

  it.each([
    ["no statusCode", { referenceNumber: "9990002222" }],
    ["a non-JSON body", "<html>maintenance</html>"],
    ["an empty body", ""],
  ])("treats a mutation response with %s as an unknown outcome, keeping the claim", async (_label, body) => {
    const response = typeof body === "string" ? new Response(body, { status: 200 }) : jsonResponse(body);
    const { fawry, store } = client({}, response);
    const error = await fawry.charges.create(CHARGE, { idempotencyKey: "k" }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(error).toMatchObject({ operation: "charges.create", merchantReference: "order_8731" });
    expect((error as Error).cause).toBeInstanceOf(GatewayServerError);
    expect(await store.get("k")).toMatchObject({ state: "held" });
  });

  it("treats a read response without a statusCode as a gateway error", async () => {
    const { fawry } = client({}, jsonResponse({ orderStatus: "PAID" }));

    await expect(fawry.payments.status("order_8731")).rejects.toBeInstanceOf(GatewayServerError);
  });
});

describe("payments.status", () => {
  it("reads the status with merchantCode, merchantRefNumber and the §3 signature in the query", async () => {
    const { fawry, fake } = client({}, jsonResponse({ ...OK, orderStatus: "PAID" }));

    expect(await fawry.payments.status("order 8731")).toEqual({ ...OK, orderStatus: "PAID" });

    const url = new URL(fake.calls[0]?.url ?? "");

    expect(fake.calls[0]?.method).toBe("GET");
    expect(`${url.origin}${url.pathname}`).toBe("https://atfawry.fawrystaging.com/ECommerceWeb/Fawry/payments/status/v2");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      merchantCode: "MC_TEST",
      merchantRefNumber: "order 8731",
      signature: await fawryStatusSignature({ merchantCode: "MC_TEST", merchantRefNumber: "order 8731" }, KEY),
    });
  });

  it("passes the caller's signal and refuses an empty reference", async () => {
    const { fawry, fake } = client();
    const reason = new Error("stop");

    await expect(fawry.payments.status("order_8731", { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    await expect(fawry.payments.status("")).rejects.toBeInstanceOf(InvalidArgumentError);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("refunds.create", () => {
  it("posts referenceNumber, refundAmount, reason, merchantCode and the §3 signature", async () => {
    const { fawry, fake } = client({}, jsonResponse(OK));

    await fawry.refunds.create({ referenceNumber: "9990002222", refundAmount: 50, reason: "damaged" }, { idempotencyKey: "refund:1" });

    expect(fake.calls[0]?.url).toBe("https://atfawry.fawrystaging.com/ECommerceWeb/Fawry/payments/refund");
    expect(sentBody(fake)).toEqual({
      referenceNumber: "9990002222",
      refundAmount: 50,
      reason: "damaged",
      merchantCode: "MC_TEST",
      signature: await fawryRefundSignature({ merchantCode: "MC_TEST", referenceNumber: "9990002222", refundAmount: 50, reason: "damaged" }, KEY),
    });
  });

  it("refuses a refund without a referenceNumber", async () => {
    await expect(client().fawry.refunds.create({ referenceNumber: "", refundAmount: 50 })).rejects.toBeInstanceOf(InvalidArgumentError);
  });
});

describe("orders.cancelUnpaid", () => {
  it("posts merchantAccount, orderRefNo, lang and the §3 signature", async () => {
    const { fawry, fake } = client({ language: "en-gb" }, jsonResponse(OK), jsonResponse(OK));

    await fawry.orders.cancelUnpaid({ orderRefNo: "9990002222" });
    await fawry.orders.cancelUnpaid({ orderRefNo: "9990002222", lang: "ar-eg" });

    expect(fake.calls[0]?.url).toBe("https://atfawry.fawrystaging.com/ECommerceWeb/api/orders/cancel-unpaid-order");
    expect(sentBody(fake, 0)).toEqual({
      orderRefNo: "9990002222",
      merchantAccount: "MC_TEST",
      lang: "en-gb",
      signature: await fawryCancelSignature({ merchantAccount: "MC_TEST", orderRefNo: "9990002222", lang: "en-gb" }, KEY),
    });
    expect(sentBody(fake, 1)).toMatchObject({
      lang: "ar-eg",
      signature: await fawryCancelSignature({ merchantAccount: "MC_TEST", orderRefNo: "9990002222", lang: "ar-eg" }, KEY),
    });
  });

  it("sends no lang when none is set, and refuses a merchantAccount from the caller", async () => {
    const { fawry, fake } = client({}, jsonResponse(OK));

    await fawry.orders.cancelUnpaid({ orderRefNo: "9990002222" });

    expect(sentBody(fake)).toEqual({
      orderRefNo: "9990002222",
      merchantAccount: "MC_TEST",
      signature: await fawryCancelSignature({ merchantAccount: "MC_TEST", orderRefNo: "9990002222" }, KEY),
    });
    await expect(fawry.orders.cancelUnpaid({ orderRefNo: "1", merchantAccount: "OTHER" })).rejects.toBeInstanceOf(InvalidArgumentError);
  });
});

describe("request() and webhooks", () => {
  it("sends other endpoints through the same pipeline, without statusCode checks", async () => {
    const { fawry, fake } = client({}, jsonResponse({ anything: true }));
    const response = await fawry.request({ method: "GET", path: "/ECommerceWeb/other", kind: "read", operation: "other" });

    expect(response.data).toEqual({ anything: true });
    expect(fake.calls[0]?.url).toBe("https://atfawry.fawrystaging.com/ECommerceWeb/other");
  });

  it("binds the notification verifier and inspector to the configured key", async () => {
    const { fawry } = client();
    const paid = {
      fawryRefNumber: "9990002222",
      merchantRefNumber: "order_8731",
      paymentAmount: 250,
      orderAmount: 250,
      orderStatus: "PAID",
      paymentMethod: "PAYATFAWRY",
    };
    const request = await signFawryNotification(paid, KEY);

    expect(await fawry.webhooks.constructNotification(request)).toMatchObject({ orderStatus: "PAID" });
    expect(await fawry.webhooks.inspectNotification(request)).toMatchObject({ valid: true });
  });
});
