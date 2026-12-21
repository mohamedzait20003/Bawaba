import type { Currency, Money } from "@bawabajs/core";
import { type MutationContext, runConformanceSuite } from "@bawabajs/core/conformance";
import { PAYFORT_CAPABILITIES, Payfort } from "@bawabajs/payfort";
import { signApsFeedback } from "@bawabajs/testing/payfort";
import { inspect } from "./support/inspect.js";

const ACCESS_CODE = "test_access_code_do_not_use";
const REQUEST_PHRASE = "test_request_phrase_do_not_use";
const RESPONSE_PHRASE = "test_response_phrase_do_not_use";

const PURCHASE = {
  command: "PURCHASE",
  merchant_reference: "order_8731",
  amount: "10000",
  currency: "AED",
  fort_id: "149295435400084008",
  response_code: "14000",
  status: "14",
};

function client(context: Partial<MutationContext> = {}): Payfort {
  return new Payfort({
    merchantIdentifier: "MERCHANT_TEST",
    accessCode: ACCESS_CODE,
    requestPhrase: REQUEST_PHRASE,
    responsePhrase: RESPONSE_PHRASE,
    shaType: "SHA-256",
    mode: "sandbox",
    allowBeta: true,
    ...context,
  });
}

const payfort = client();
const valid = await signApsFeedback(PURCHASE, RESPONSE_PHRASE, "SHA-256");
const { signature: _signature, ...unsigned } = JSON.parse(valid.rawBody) as Record<string, unknown>;
const { command: _command, ...withoutCommand } = PURCHASE;

function changed(field: string, value: unknown) {
  return { name: field, request: { ...valid, rawBody: JSON.stringify({ ...unsigned, [field]: value, signature: valid.signature }) } };
}

await runConformanceSuite({
  gateway: "payfort",
  client: payfort,
  secrets: [ACCESS_CODE, REQUEST_PHRASE, RESPONSE_PHRASE],
  capabilities: PAYFORT_CAPABILITIES,
  operations: [
    "checkout.PURCHASE",
    "checkout.AUTHORIZATION",
    "payments.capture",
    "payments.voidAuthorization",
    "payments.refund",
    "payments.checkStatus",
    "webhooks.feedback",
  ],
  money: {
    currencies: ["AED", "SAR", "EGP", "KWD", "BHD", "OMR", "JOD", "QAR", "USD"],
    toGateway: (money: Money) => money.minor,
    fromGateway: (value, currency: Currency) => ({ minor: value as number, currency }),
  },
  webhooks: [
    {
      name: "transaction feedback",
      valid,
      tampered: {
        missingSignature: { ...valid, rawBody: JSON.stringify(unsigned) },
        wrongSignature: { ...valid, rawBody: JSON.stringify({ ...unsigned, signature: "0".repeat(64) }) },
        changedSignedFields: Object.keys(PURCHASE).map((field) => changed(field, "changed")),
        unknownEventType: await signApsFeedback({ ...PURCHASE, command: "TOKENIZATION" }, RESPONSE_PHRASE, "SHA-256"),
        missingEventType: await signApsFeedback(withoutCommand, RESPONSE_PHRASE, "SHA-256"),
      },
      verify: (input) => payfort.webhooks.constructFeedback(input),
      inspect: (input) => payfort.webhooks.inspectFeedback(input),
    },
  ],
  mutations: [
    {
      operation: "payments.capture",
      idempotencyKey: "capture:order_8731",
      run: (context) =>
        client(context).payments.capture({ merchant_reference: "order_8731", amount: 10000, currency: "AED" }, { idempotencyKey: "capture:order_8731" }),
    },
    {
      operation: "payments.voidAuthorization",
      idempotencyKey: "void:order_8731",
      run: (context) => client(context).payments.voidAuthorization({ merchant_reference: "order_8731" }, { idempotencyKey: "void:order_8731" }),
    },
    {
      operation: "payments.refund",
      idempotencyKey: "refund:order_8731:1",
      run: (context) =>
        client(context).payments.refund({ merchant_reference: "order_8731", amount: 5000, currency: "AED" }, { idempotencyKey: "refund:order_8731:1" }),
    },
  ],
  inspect,
});
