import { assertNoCardData, InvalidArgumentError } from "@bawabajs/core";
import { describe, expect, it } from "vitest";

describe("assertNoCardData", () => {
  it.each([
    ["cardNumber", { cardNumber: "4111111111111111" }],
    ["card_number (APS)", { card_number: "4111111111111111" }],
    ["cardNo", { cardNo: "4111111111111111" }],
    ["cvv", { cvv: "123" }],
    ["CVC", { CVC: "123" }],
    ["card_security_code (APS)", { card_security_code: "123" }],
    ["expiry_date (APS)", { expiry_date: "2705" }],
    ["cardExpiry", { cardExpiry: "05/27" }],
    ["PAN", { PAN: "4111111111111111" }],
    ["cardPan", { cardPan: "4111111111111111" }],
    ["card_pan", { card_pan: "4111111111111111" }],
    ["a nested card object", { card: { number: "4111111111111111", cvv: "123" } }],
    ["a card number inside an array", { items: [{ id: "1" }, { cardNumber: "4111111111111111" }] }],
  ])("refuses %s", (_label, value) => {
    expect(() => assertNoCardData(value, "fawry")).toThrow(InvalidArgumentError);
    expect(() => assertNoCardData(value, "fawry")).toThrow(expect.objectContaining({ gateway: "fawry" }));
  });

  it("accepts names that only contain pan or expiry, primitives, and values that refer to themselves", () => {
    const meta: Record<string, unknown> = { company: "Acme", expansion: true, panel: "a", paymentExpiry: 1, orderExpiryDate: "2027-01-01" };
    meta.self = meta;

    expect(() => assertNoCardData({ meta, list: [1, "two", null] }, "payfort")).not.toThrow();
    expect(() => assertNoCardData("4111111111111111", "payfort")).not.toThrow();
    expect(() => assertNoCardData(null, "payfort")).not.toThrow();
  });
});
