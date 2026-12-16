import { fromDecimalString, InvalidArgumentError, sha256, toDecimalString } from "@bawabajs/core";
import { GATEWAY } from "./constants.js";

export type SignedField = string | number | null | undefined;

const LEADING_ZERO = /^0\d/;

// Fawry writes amounts in signatures with exactly 2 decimals (250 → "250.00"). Nothing is rounded: an amount that
// would need rounding, a negative or non-finite one, or a string with leading zeros ("0250") is refused.
export function formatAmount(amount: unknown, name?: string): string {
  const label = `The Fawry ${name ?? "amount"}`;

  if (!(typeof amount === "string" || (typeof amount === "number" && Number.isFinite(amount)))) {
    throw new InvalidArgumentError(`${label} must be a finite number`, { gateway: GATEWAY });
  }

  if (typeof amount === "string" && LEADING_ZERO.test(amount)) {
    throw new InvalidArgumentError(`${label} must not have leading zeros`, { gateway: GATEWAY });
  }

  try {
    return toDecimalString(fromDecimalString(String(amount), "EGP"));
  } catch (error) {
    throw new InvalidArgumentError(`${label} is not valid: ${(error as Error).message}`, { gateway: GATEWAY, cause: error });
  }
}

function field(value: SignedField): string {
  return value === undefined || value === null ? "" : String(value);
}

export function signFields(fields: readonly SignedField[], secureKey: string): Promise<string> {
  return sha256(`${fields.map(field).join("")}${secureKey}`);
}

export interface ChargeSignatureFields {
  readonly merchantCode: string;
  readonly merchantRefNum: string;
  readonly customerProfileId?: string | null;
  readonly paymentMethod: string;
  readonly amount: number;
}

export function chargeSignature(fields: ChargeSignatureFields, secureKey: string): Promise<string> {
  const { merchantCode, merchantRefNum, customerProfileId, paymentMethod, amount } = fields;

  return signFields([merchantCode, merchantRefNum, customerProfileId, paymentMethod, formatAmount(amount, "amount")], secureKey);
}

export function statusSignature(merchantCode: string, merchantRefNumber: string, secureKey: string): Promise<string> {
  return signFields([merchantCode, merchantRefNumber], secureKey);
}

export interface RefundSignatureFields {
  readonly merchantCode: string;
  readonly referenceNumber: string;
  readonly refundAmount: number;
  readonly reason?: string | null;
}

export function refundSignature(fields: RefundSignatureFields, secureKey: string): Promise<string> {
  return signFields([fields.merchantCode, fields.referenceNumber, formatAmount(fields.refundAmount, "refundAmount"), fields.reason], secureKey);
}

export interface CancelSignatureFields {
  readonly merchantAccount: string;
  readonly orderRefNo: string;
  readonly lang?: string;
}

export function cancelSignature(fields: CancelSignatureFields, secureKey: string): Promise<string> {
  return signFields([fields.merchantAccount, fields.orderRefNo, fields.lang], secureKey);
}
