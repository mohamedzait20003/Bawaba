import { fromDecimalString, InvalidArgumentError, sha256, toDecimalString } from "@bawabajs/core";

export type SignedField = string | number | undefined;

// Fawry writes amounts in signatures with exactly 2 decimals (250 → "250.00"). Nothing is rounded:
// an amount that would need rounding, a negative amount or a non-finite one is refused.
export function formatAmount(amount: number | string): string {
  if (typeof amount === "number" && !Number.isFinite(amount)) {
    throw new InvalidArgumentError("A Fawry amount must be a finite number");
  }

  return toDecimalString(fromDecimalString(String(amount), "EGP"));
}

function field(value: SignedField): string {
  return value === undefined ? "" : String(value);
}

export function signFields(fields: readonly SignedField[], secureKey: string): Promise<string> {
  return sha256(`${fields.map(field).join("")}${secureKey}`);
}

export interface ChargeSignatureFields {
  readonly merchantCode: string;
  readonly merchantRefNum: string;
  readonly customerProfileId?: string;
  readonly paymentMethod: string;
  readonly amount: number;
}

export function chargeSignature(fields: ChargeSignatureFields, secureKey: string): Promise<string> {
  const { merchantCode, merchantRefNum, customerProfileId, paymentMethod, amount } = fields;

  return signFields([merchantCode, merchantRefNum, customerProfileId, paymentMethod, formatAmount(amount)], secureKey);
}

export function statusSignature(merchantCode: string, merchantRefNumber: string, secureKey: string): Promise<string> {
  return signFields([merchantCode, merchantRefNumber], secureKey);
}

export interface RefundSignatureFields {
  readonly merchantCode: string;
  readonly referenceNumber: string;
  readonly refundAmount: number;
  readonly reason?: string;
}

export function refundSignature(fields: RefundSignatureFields, secureKey: string): Promise<string> {
  return signFields([fields.merchantCode, fields.referenceNumber, formatAmount(fields.refundAmount), fields.reason], secureKey);
}

export interface CancelSignatureFields {
  readonly merchantAccount: string;
  readonly orderRefNo: string;
  readonly lang?: string;
}

export function cancelSignature(fields: CancelSignatureFields, secureKey: string): Promise<string> {
  return signFields([fields.merchantAccount, fields.orderRefNo, fields.lang], secureKey);
}
