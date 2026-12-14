import { fromDecimalString, type Money, toDecimalString } from "@bawabajs/core";
import { type MutationContext, runConformanceSuite } from "@bawabajs/core/conformance";
import { FAWRY_CAPABILITIES, Fawry, formatAmount } from "@bawabajs/fawry";
import { signFawryNotification } from "@bawabajs/testing/fawry";
import { inspect } from "./support/inspect.js";

const KEY = "test_secure_key_do_not_use";

const PAID = {
  fawryRefNumber: "9990002222",
  merchantRefNumber: "order_8731",
  paymentAmount: 250,
  orderAmount: 250,
  orderStatus: "PAID",
  paymentMethod: "PAYATFAWRY",
  paymentRefrenceNumber: "1234567",
};

function client(context: Partial<MutationContext> = {}): Fawry {
  return new Fawry({ merchantCode: "MC_TEST", secureKey: KEY, mode: "staging", allowBeta: true, ...context });
}

const fawry = client();
const valid = await signFawryNotification(PAID, KEY);
const { messageSignature: _signature, ...unsigned } = JSON.parse(valid.rawBody) as Record<string, unknown>;
const { orderStatus: _status, ...withoutStatus } = PAID;

function changed(field: string, value: unknown) {
  return { name: field, request: { ...valid, rawBody: JSON.stringify({ ...unsigned, [field]: value, messageSignature: valid.signature }) } };
}

await runConformanceSuite({
  gateway: "fawry",
  client: fawry,
  secrets: [KEY],
  capabilities: FAWRY_CAPABILITIES,
  operations: ["charges.create", "payments.status", "refunds.create", "orders.cancelUnpaid", "webhooks.notification"],
  money: {
    currencies: ["EGP"],
    toGateway: (money: Money) => Number(toDecimalString(money)),
    fromGateway: (value, currency) => fromDecimalString(formatAmount(value as number), currency),
  },
  webhooks: [
    {
      name: "server notification V2",
      valid,
      tampered: {
        missingSignature: { ...valid, rawBody: JSON.stringify(unsigned) },
        wrongSignature: { ...valid, rawBody: JSON.stringify({ ...unsigned, messageSignature: "0".repeat(64) }) },
        changedSignedFields: [
          changed("fawryRefNumber", "9990002223"),
          changed("merchantRefNumber", "order_8732"),
          changed("paymentAmount", 1),
          changed("orderAmount", 1),
          changed("orderStatus", "EXPIRED"),
          changed("paymentMethod", "CARD"),
          changed("paymentRefrenceNumber", "7654321"),
        ],
        unknownEventType: await signFawryNotification({ ...PAID, orderStatus: "SETTLED" }, KEY),
        missingEventType: await signFawryNotification(withoutStatus, KEY),
      },
      verify: (input) => fawry.webhooks.constructNotification(input),
      inspect: (input) => fawry.webhooks.inspectNotification(input),
    },
  ],
  mutations: [
    {
      operation: "charges.create",
      idempotencyKey: "charge:order_8731",
      run: (context) =>
        client(context).charges.create({ merchantRefNum: "order_8731", paymentMethod: "PAYATFAWRY", amount: 250 }, { idempotencyKey: "charge:order_8731" }),
    },
    {
      operation: "refunds.create",
      idempotencyKey: "refund:order_8731:1",
      run: (context) => client(context).refunds.create({ referenceNumber: "9990002222", refundAmount: 50 }, { idempotencyKey: "refund:order_8731:1" }),
    },
    {
      operation: "orders.cancelUnpaid",
      idempotencyKey: "cancel:order_8731",
      run: (context) => client(context).orders.cancelUnpaid({ orderRefNo: "9990002222" }, { idempotencyKey: "cancel:order_8731" }),
    },
  ],
  inspect,
});
