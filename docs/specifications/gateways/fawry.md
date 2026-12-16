# Fawry: gateway specification

*Package `@bawabajs/fawry`. Last updated 14 December 2026.*

**Validation status:** no sandbox yet, so every operation is `beta`. The client and the V2 verifier were built on Day 4 (ROADMAP §6) from this file alone.

**Sources:**
- **Fawry's official portal** was unreachable during research, and again on 8 December 2026 (every page reset the connection; `developer.fawry.com` does not resolve), so most facts are **Secondary**: API catalogues, a community guide, a PHP validator package, and Sarraf's implementation (synthetic fixtures only; every Sarraf Fawry status row is `verified: false`).

This file is the source of truth for `@bawabajs/fawry`. When a sandbox or the official portal contradicts it, update this file first, then the code, then `docs/logs/validation.md`. The labels are defined in [PRODUCT_REQUIREMENTS](../../requirements/PRODUCT_REQUIREMENTS.md).

---

## 1. Overview

| Item | Value |
|---|---|
| Market | Egypt (EGP) |
| Methods | Cards (including 3DS), e-wallets (`MWALLET`), ValU, instalments, **PayAtFawry** reference codes paid later at an outlet |
| Facade result kind | `reference` (PayAtFawry). Card payments without raw card data need Fawry's hosted checkout, which gives a `redirect` (FWY-08). |
| Amount format | Decimal, 2 dp (`"0.00"`); JSON bodies carry numbers |
| Signature family | **Plain SHA-256** hex with `secureKey` appended (not an HMAC); the field order differs per operation |
| Server-side idempotency | None (`merchantRefNum` is unique per merchant) |
| Test vs live | Different hosts |

## 2. Configuration

| Option | Used for | Secret |
|---|---|---|
| `merchantCode` | Every request (`merchantCode`, or `merchantAccount` for cancel) | No |
| `secureKey` | Appended to every signed string | Yes |
| `mode` | `"staging" \| "production"` | No |
| `language` | `language` / `lang` (e.g. `"en-gb"` or `"ar-eg"`; the values are Uncertain) | No |

**Hosts (Secondary):** staging `https://atfawry.fawrystaging.com`, production `https://www.atfawry.com`.

## 3. Operations and request signatures

Every signature is `sha256Hex(concat(fields) + secureKey)`. Missing and `null` fields become `""`, and amounts are always written to **2 dp** (`250` → `"250.00"`). An amount that would need rounding, or a string amount with leading zeros (`"0250"`), is refused rather than reinterpreted (Proposal, Day 4).

| Client method | HTTP | Signed fields, in order | Kind | Label |
|---|---|---|---|---|
| `charges.create` | `POST /ECommerceWeb/Fawry/payments/charge` | `merchantCode, merchantRefNum, customerProfileId, paymentMethod, amount(2dp)` | mutation | Secondary (FWY-01) |
| `payments.status` | `GET /ECommerceWeb/Fawry/payments/status/v2?merchantCode&merchantRefNumber&signature` | `merchantCode, merchantRefNumber` | read | Secondary (FWY-02) |
| `refunds.create` | `POST /ECommerceWeb/Fawry/payments/refund` | `merchantCode, referenceNumber, refundAmount(2dp), reason` | mutation | Path Secondary (apis.io); signature Uncertain |
| `orders.cancelUnpaid` | `POST /ECommerceWeb/api/orders/cancel-unpaid-order` | `merchantAccount, orderRefNo, lang` | mutation | Path Secondary; signature Uncertain |
| `checkout.init` (hosted checkout, if FWY-08 confirms it) | `POST /fawrypay-api/api/payments/init` | `merchantCode, merchantRefNum, customerProfileId, returnUrl`, then for each item sorted by `itemId`: `itemId, quantity, price(2dp)` | mutation | Uncertain |

**Request fields:**
- **Charge body** (Secondary): `merchantCode`, `merchantRefNum`, `customerProfileId`, `customerName`, `customerMobile`, `customerEmail`, `paymentMethod` (`PAYATFAWRY`, …), `amount` (number), `currencyCode` (`EGP`), `description`, `paymentExpiry`, `chargeItems` (`itemId`, `description`, `price`, `quantity`), `language`, `signature`.
- **Charge response:** `type`, `referenceNumber`, `merchantRefNumber`, `expirationTime`, `statusCode`, `statusDescription`, `orderStatus`.
- **Mobile format:** Fawry expects local Egyptian numbers (`01xxxxxxxxx`), so convert from `+20…` (Secondary).

**Errors inside 200 responses:** Fawry reports failures in the body's `statusCode` even on HTTP 200, and a `statusCode` other than 200 is a failure. Secondary codes:
- `9946`: duplicate reference;
- `9901` / `9919`: authentication or signature errors.

The client maps these to `ApiError` subclasses that carry the HTTP status and keep the body in `raw`: `9901` and `9919` → `AuthenticationError`, any other code → `BadRequestError` (Proposal, Day 4). `statusCode` is accepted as a number or a string.

**The idempotency claim stays held** after a failure inside a 200, because the status isn't a 4xx (Proposal, Day 4; this replaces the earlier proposal to treat it as a definite failure). The codes are Secondary, and `9946` means an earlier charge with that reference may exist, so the safe side is to reconcile before retrying. Revisit once a sandbox shows which codes mean "nothing happened".

A mutation response without a readable `statusCode` (not JSON, empty, or missing the field) throws `OutcomeUnknownError`, with a `GatewayServerError` as its cause; on a read it throws `GatewayServerError`.

**Client rules (Proposal, Day 4):**
- `merchantCode` (`merchantAccount` for cancel) and `signature` are set by the client; passing them is refused in any spelling (`MerchantCode`, `merchant_code`).
- Any parameter that looks like card data (`cardNumber`, `cvv`, `cvc`, a `pan` word such as `cardPan`, …) is refused at every depth, including nested objects and `chargeItems`: no method sends raw card data.
- Unknown fields pass through untouched.
- The idempotency fingerprint covers the unsigned body, so it includes `merchantCode` and the language sent.
- Every mutation sets `merchantReference` on an `OutcomeUnknownError`: `merchantRefNum` (charge), `referenceNumber` (refund) or `orderRefNo` (cancel).
- An error message shows the `statusCode` only when it is a short number; anything else stays in `raw`.
- `language` / `lang` are sent only when configured or passed (FWY-11).
- The mobile conversion (`+20…` → `01…`) belongs to the facade (Day 11); the native client sends `customerMobile` as given.

## 4. Server notification V2

- **Delivery:** a POST with JSON to the merchant's notification URL. **How that URL is configured is Uncertain** (FWY-04).
- **Fields** (Secondary): `requestId`, `fawryRefNumber`, `merchantRefNumber`, `customerMobile`, `customerMail`, `paymentAmount`, `orderAmount`, `fawryFees`, `orderStatus`, `paymentMethod`, `paymentTime`, `paymentRefrenceNumber` (Fawry's spelling), `orderExpiryDate`, `orderItems`, `messageSignature`.
- **Signature (Secondary, FWY-03):** `messageSignature` is plain SHA-256 hex over:

  ```text
  fawryRefNumber + merchantRefNumber + paymentAmount(2dp) + orderAmount(2dp)
  + orderStatus + paymentMethod + paymentRefrenceNumber ("" if missing) + secureKey
  ```

  The JSON carries `250`, but the signature uses `250.00`. Rule 2 still applies: verify from the raw body, and reformat the amounts exactly as the recipe says.
- **Values in the signed string (Proposal, Day 4):** a missing or `null` field signs as `""`; strings as received; other numbers only when they are safe integers; anything else (objects, booleans, unsafe integers, amounts that would need rounding, amount strings with leading zeros) fails closed. The `@bawabajs/testing/fawry` signer refuses the same values.
- **`inspectNotification`** never throws, and reports nothing as valid without `allowBeta: true`, like `constructNotification`.
- **`signed` fields:** the seven fields above. Everything else (customer data, fees, items, times) is untrusted.
- **Event type:** `orderStatus` must be one of the §5 values, even on a validly signed notification; a missing or unknown one fails closed.
- **V1 notifications** use MD5 and a different format. **Reject them** with a clear message. Since the V1 format isn't documented here, the verifier recognises one by its 32-hex-character (MD5-length) `messageSignature` (Proposal, Day 4).
- **Acknowledgement and retries:** Uncertain (FWY-05).
- **Dedupe key:** `fawry:{fawryRefNumber}:{orderStatus}` (to confirm, FWY-06).

## 5. Status mapping (draft)

From Sarraf's table (Secondary). Every row is `verified: false`.

| `orderStatus` | Bawaba status | Event type |
|---|---|---|
| `NEW` / `UNPAID`, method `PAYATFAWRY` | `awaiting_payment` | `payment.pending` |
| `NEW` / `UNPAID`, card or wallet | `pending` | `payment.pending` |
| `PAID` | `succeeded` | `payment.succeeded` |
| `EXPIRED` | `expired` | `payment.expired` |
| `CANCELED` / `CANCELLED` | `canceled` | `payment.canceled` |
| `REFUNDED` | `refunded` | `refund.succeeded` |
| `PARTIAL_REFUNDED` | `partially_refunded` | `refund.succeeded` |
| `FAILED` | `failed` | `payment.failed` |

The payment-method values `PAYATFAWRY`, `CARD`, `MWALLET`, `VALU` and `CASHONDELIVERY` are Secondary.

## 6. Facade mapping

| Facade item | Mapping |
|---|---|
| `createPayment` (PayAtFawry) | `charges.create` with `PAYATFAWRY`. The result is `reference`: `referenceNumber`, `expiresAt` from `expirationTime`, and `gatewayPaymentId` = the reference number. |
| `createPayment` (card or wallet) | `beta`: through hosted checkout (`redirect`) once FWY-08 is settled |
| `retrievePayment` / `reconcile` | `payments.status` by `merchantRefNumber` |
| `refund` | `refunds.create` (by `referenceNumber`) |
| `void` | `orders.cancelUnpaid` for an unpaid reference code. Card voids are `unsupported` until confirmed. |
| `capture` | Auth/capture exists in the API catalogue; paths are Uncertain, so it starts `unsupported` |
| `confirmWithStatusQuery` default | **On.** The notification signs few fields, and the recipe is Secondary. |

## 7. Test vectors

- **Needed:** a documented example of each request signature and a real V2 notification (paid, expired, refunded), with the expected `messageSignature`.
- **Available now:** none official. Sarraf's Fawry fixtures and the `appssquare/payment-validator` recipe are synthetic or third-party. They can be used to cross-check our reading of the recipe, never as proof.
- **What the Day 4 tests use (FWY-12):** request signatures are checked against the `@bawabajs/testing/fawry` request signers (`fawryChargeSignature`, `fawryStatusSignature`, `fawryRefundSignature`, `fawryCancelSignature`), written from §3, whose own tests use the concatenation written out by hand. The verifier is checked against `signFawryNotification`, written from §4. All of them prove our reading of this file only. When a gateway-provided example or a sandbox notification arrives, add it as a test first.

## 8. Open questions

| ID | Question |
|---|---|
| FWY-01 | The charge path, body and signature order, from the official portal |
| FWY-02 | The status v2 path and its signature |
| FWY-03 | The notification V2 field list and order |
| FWY-04 | How the notification URL is set (per request or in the dashboard) |
| FWY-05 | The acknowledgement code and retry policy |
| FWY-06 | The dedupe-key fields |
| FWY-07 | Amount-format edge cases (e.g. `paymentAmount` ≠ `orderAmount` when fees apply) |
| FWY-08 | Card and wallet flows without raw card data (hosted checkout `payments/init`?) |
| FWY-09 | How to "pay" a reference code in staging |
| FWY-10 | The refund and cancel signature orders; transaction listing; saved cards |
| FWY-11 | Allowed `language` values |
| FWY-12 | A gateway-provided test vector for each signature (a documented example or a real notification); none was reachable on Day 4 |

## 9. Validation checklist

- [ ] Read the official server-API pages and correct this file.
- [ ] Create a PayAtFawry charge in staging and pay it.
- [ ] Capture paid, expired and refunded V2 notifications, and reproduce `messageSignature`.
- [ ] Reproduce the charge, status, refund and cancel signatures from Fawry's examples.
- [ ] Try a duplicate `merchantRefNum` and record the code.

## 10. Traps

- **Not an HMAC:** the signature is a plain hash with the key appended. Using HMAC gives a wrong signature that still "looks" valid.
- **Amount formatting:** amounts in signatures are always 2 dp; the JSON uses numbers.
- **Spelling:** `paymentRefrenceNumber` is Fawry's spelling.
- **HTTP 200 doesn't mean success:** check `statusCode`.
- **No separator between signed fields:** the notification signature can't tell where one field ends and the next begins. `fawryRefNumber: "9990002222", merchantRefNumber: "8731"` and `"99900022228", "731"` sign the same string, so one genuine notification can be re-targeted to an order whose reference is a prefix or suffix of the original. Match on `fawryRefNumber` and confirm with a status query (the facade's `confirmWithStatusQuery` default is on, §6).

## 11. Sources

- Official portal, to confirm: [developer.fawrystaging.com](https://developer.fawrystaging.com/docs/server-apis/server-apis-overview)
- Secondary:
  - [API catalogue](https://providers.apievangelist.com/providers/fawry/)
  - [apis.io refunds](https://apis.io/apis/fawry/fawry-refunds-api/) and [orders](https://apis.io/apis/fawry/fawry-orders-api/)
  - [community guide](https://dev.to/_moehab/a-comprehensive-guide-to-integrate-fawrypay-api-into-your-own-restful-api-server-478d)
  - [appssquare/payment-validator](https://packagist.org/packages/appssquare/payment-validator)
- Sarraf `packages/fawry/src/{client,signature,mappers}.ts`, commit `9e4bc8f` (Apache-2.0; read for design, not copied)
