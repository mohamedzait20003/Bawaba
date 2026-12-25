# Amazon Payment Services (formerly PayFort): gateway specification

*Package `@bawabajs/payfort`. Last updated 18 December 2026.*

**Validation status:** no sandbox yet, so every operation is `beta`. The client was built on Day 5 (ROADMAP §7).

**Sources:**
- **paymentservices.amazon.com:** read 17 November 2026, and the operation and error-code pages again on 17 December 2026 (Verified unless marked).
- **docs.payfort.com** (`/docs/in-common/build`, the legacy PayFort docs): the signature worked examples, read 17 December 2026 (§7).

This file is the source of truth for `@bawabajs/payfort`. When a sandbox contradicts it, update this file first, then the code, then `docs/logs/validation.md`. The labels are defined in [PRODUCT_REQUIREMENTS](../../requirements/PRODUCT_REQUIREMENTS.md).

**Naming:** the package follows the API's host names (`*.payfort.com`). Its README calls it "a client for the Amazon Payment Services (formerly PayFort) API". Never put "amazon" in a package name, and never use the logo.

---

## 1. Overview

| Item | Value |
|---|---|
| Markets | UAE, KSA, Egypt, Kuwait, Qatar, Oman, Bahrain, Jordan |
| Methods (depend on account configuration) | **Egypt:** Meeza, Apple Pay, valU. **Gulf:** mada, KNET, NAPS, OmanNet, Benefit, STC Pay, Tabby, Tamara. |
| Checkout | **A browser form POST** of signed fields to the hosted `paymentPage`. It must not be embedded in an iframe. |
| Facade result kind | `form_post` |
| Amount format | **Integer minor units** ("AED ×100, KWD ×1000"), the same model as Bawaba's `Money` |
| Signature family | A hash of sorted `name=value` pairs, wrapped with a phrase at both ends; the SHA type is configurable |
| Server-side idempotency | `merchant_reference` must be unique per merchant; `maintenance_reference` allows a refund retry (APS-03) |
| Test vs live | Different hosts |

## 2. Configuration

| Option | Wire name / use | Secret |
|---|---|---|
| `merchantIdentifier` | `merchant_identifier` | No |
| `accessCode` | `access_code` | Yes (treat as secret) |
| `requestPhrase` | The SHA request phrase: signs requests | Yes |
| `responsePhrase` | The SHA response phrase: verifies responses and feedback | Yes |
| `shaType` | Set in the merchant dashboard; must match it. **The docs conflict** (APS-01): the configuration table lists SHA-256 (recommended), SHA-512 and SHA-128, while the signature calculator lists SHA-256, SHA-512, HMAC-SHA256 and HMAC-SHA512. | No |
| `mode` | `"sandbox" \| "production"` | No |

The dashboard sections are "Merchant Management → Security Settings" for the credentials and "Technical Settings" for the SHA type and feedback URLs. Rotating the phrases every 90 days is recommended.

**Hosts (Verified):**

| Use | Sandbox | Production |
|---|---|---|
| Hosted checkout (`paymentPage`, browser form POST) | `https://sbcheckout.payfort.com/FortAPI/paymentPage` | `https://checkout.payfort.com/FortAPI/paymentPage` |
| Server-to-server (`paymentApi`, JSON) | `https://sbpaymentservices.payfort.com/FortAPI/paymentApi` | `https://paymentservices.payfort.com/FortAPI/paymentApi` |

## 3. Operations

| Client method | Endpoint | Command and key fields | Kind | Label |
|---|---|---|---|---|
| `checkout.formFields()` | `paymentPage` (built locally; the browser POSTs it) | `command: PURCHASE` or `AUTHORIZATION`; `access_code`, `merchant_identifier`, `merchant_reference`, `amount`, `currency`, `language`, `customer_email`, `return_url`, `signature` | — (no server call) | Verified |
| `payments.capture` | `paymentApi` | `command: CAPTURE`; `merchant_reference` or `fort_id`, `amount`; within 7 days of authorization | mutation | Verified |
| `payments.voidAuthorization` | `paymentApi` | `command: VOID_AUTHORIZATION`; `merchant_reference` or `fort_id`; within 7 days, before capture | mutation | Verified |
| `payments.refund` | `paymentApi` | `command: REFUND`; `merchant_reference` or `fort_id`, `amount`; optional `maintenance_reference` | mutation | Verified |
| `payments.checkStatus` | `paymentApi` | `query_command: CHECK_STATUS`; `merchant_reference` or `fort_id`, or `maintenance_reference` for one refund | read | Verified |

**Server-to-server details:**
- Every request carries `access_code`, `merchant_identifier`, `language` and `signature`.
- Responses carry `response_code`, `response_message`, `status` and `signature`.
- **Failures arrive inside 200 responses** through `response_code`: five digits, where the first two are the status and the last three the message (APS error-codes page, Verified 17 December 2026). The client maps them (§5).
- **Field details (Verified 17 December 2026):** every request has `language` (`en` or `ar`), mandatory. Capture and refund need `amount` and `currency`; void has neither. Refund accepts an optional `maintenance_reference`, which APS describes as allowing "retry of refund request using the same reference if the transaction was declined". Check status uses `query_command`, not `command`, and returns `authorized_amount`, `captured_amount`, `refunded_amount` and `transaction_status`/`transaction_code`/`transaction_message` for the last operation.
- **`merchant_reference` or `fort_id`:** the parameter tables mark `merchant_reference` mandatory for capture, void and refund, but the text says at least one of the two is required (APS-09).
- **Verify the response signature** of every server-to-server response (4.2) before using it.

**Excluded:** tokenization and direct card APIs ("merchant page" / own form). They involve raw card data.

**Client rules (Proposal, Day 5):**
- The client sets `command` (or `query_command`), `access_code`, `merchant_identifier` and `signature`; passing them is refused in any spelling. For `checkout.formFields` the caller chooses `command`, and only `PURCHASE` and `AUTHORIZATION` are declared.
- Card data (`card_number`, `card_security_code`, `expiry_date`, …) is refused at every depth.
- `language` defaults to `en`; a configured or passed value is sent instead.
- Amounts are integer minor units: non-negative safe integers, or strings of digits without leading zeros. They are sent as given.
- Capture, void, refund and check status need `merchant_reference` or `fort_id` (APS-09).
- `checkout.formFields` returns `{ action, method: "POST", fields }` with every value as a string and nulls left out. The access code is in the form, by APS's design; the phrases never leave the server.
- **Responses:** the signature is verified with the response phrase before anything else is read. On a mutation, a missing or wrong signature, a body that isn't a JSON object, or a missing `response_code` throws `OutcomeUnknownError`; on a read, `SignatureVerificationError` or `GatewayServerError`.
- **Result:** the first two digits of `response_code` must be the operation's success status: `04` capture, `08` void, `06` refund, `12` check status. On a mutation, `15`, `19`, `20` or message `777` throws `OutcomeUnknownError`, even with the success status (`04777` is a capture APS processed but could not confirm). Message `008`, `009` or `010` throws `AuthenticationError`; anything else `BadRequestError`, carrying HTTP 200, so the idempotency claim stays held.
- The idempotency fingerprint covers the unsigned body without `access_code`, so it includes `merchant_identifier` and no credential reaches the store.
- `maintenance_reference` is a wire field only, not the idempotency key (APS-03).

## 4. Signatures

### 4.1 Request signature

1. Take every parameter that will be sent (excluding `signature`).
2. Sort them by name (case-sensitive).
3. Concatenate them as `name=value` with **no separators**. Nulls are excluded; empty strings are kept as `name=`.
4. Wrap the string with the **request phrase at both ends**: `{phrase}{pairs}{phrase}`.
5. Hash it with the configured SHA type, as hex.

**SHA-256: Verified 17 December 2026** against APS's own worked examples (§7). SHA-512 follows the same steps but has no vector. APS's examples write the hex in uppercase, and its API samples in lowercase; which case APS accepts on requests is APS-08.

For HMAC variants, whether the phrase also serves as the key, or whether the plain wrap still applies, is Uncertain (APS-01). Support SHA-256 and SHA-512 first; the HMAC variants stay `beta`.

### 4.2 Response and feedback signature

- **Recipe:** remove `signature` from the received parameters, then recompute 4.1 using the **response phrase**.
- **Feedback:** whether feedback is signed this way is Uncertain (APS-02). It is expected, but not stated.

### 4.3 Feedback (webhooks)

- **Types:** "Direct Transaction Feedback" for immediate results, and "Notification Feedback" for later changes (capture, refund, delayed status). Both are JSON POSTs to URLs configured in "Technical Settings".
- **Acknowledgement:** the merchant **must answer 2xx**.
- **Retries:** not documented (APS-04).
- **`signed` fields:** all received parameters except `signature`, once APS-02 is confirmed. Until then, every field is treated as untrusted and the status re-query is on.
- **Dedupe key:** `payfort:{fort_id}:{command}:{status}`.
- **Verifier (Proposal, Day 5, `beta` until APS-02):** a JSON body; the signature is checked with the response phrase over every other field; `command` must be `PURCHASE`, `AUTHORIZATION`, `CAPTURE`, `REFUND` or `VOID_AUTHORIZATION`, otherwise it fails closed; `signed` holds every field except `signature` and nulls. Values must be strings or safe integers; anything else fails closed. `inspectFeedback` never throws, shows the sorted pairs without the phrase, and reports nothing as valid without `allowBeta: true`.

## 5. Status mapping (draft)

APS reports a two-part result: a `status` and a 5-digit `response_code`. APS's status table (error-codes page, Verified 17 December 2026) includes: `02` authorization success, `03` authorization failed, `04` capture success, `05` capture failed, `06` refund success, `07` refund failed, `08` authorization voided, `09` void failed, `11` check status failed, `12` check status success, `13` purchase failure, `14` purchase success, `15` uncertain transaction, `19` transaction pending, `20` on hold. Message codes include `000` success, `008` signature mismatch, `009` invalid merchant identifier, `010` invalid access code and `777` "processed, but failed to receive confirmation".

**APS's own samples are inconsistent** (APS-07): the void sample has `response_code` `08000` with `status` `04`, and the check-status and hosted-checkout samples pair `12000` and `14000` with `status` `20`. The client therefore reads an operation's result from the first two digits of `response_code`. Every row below is `verified: false`.

| APS result | Bawaba status |
|---|---|
| `PURCHASE` success | `succeeded` |
| `AUTHORIZATION` success | `authorized` |
| `CAPTURE` success | `succeeded` |
| `VOID_AUTHORIZATION` success | `canceled` |
| `REFUND` success | `refunded` / `partially_refunded` (by totals from `checkStatus`) |
| Declined or failed | `failed` |
| Pending or 3DS in progress | `pending` / `requires_action` |

## 6. Facade mapping

| Facade item | Mapping |
|---|---|
| `createPayment` | `checkout.formFields()` returns `form_post`: `{ action: paymentPage URL, fields, merchantReference }`. There is **no gateway ID until feedback arrives**: `fort_id` comes with it. |
| `retrievePayment` / `reconcile` | `payments.checkStatus` by `merchant_reference` or `fort_id` |
| `refund` | `payments.refund`. The `idempotencyKey` maps to `maintenance_reference` once APS-03 is confirmed. |
| `capture` / `void` | `payments.capture` / `payments.voidAuthorization` (7-day windows) |
| `confirmWithStatusQuery` default | **On**, until APS-02 confirms that feedback is signed |

## 7. Test vectors

- **Needed:** an example from APS's signature calculator for each SHA type (a known input and its output); a sandbox `PURCHASE` round trip; and captured direct and notification feedback with signatures.
- **Available now (gateway-provided, used as tests on Day 5):** two SHA-256 worked examples from the legacy docs at `docs.payfort.com/docs/in-common/build`, read 17 December 2026. Both use the request phrase `PASS`. The page notes that "all values mentioned in the examples are fictitious"; they are still APS's own input and output.
  1. `access_code=SILgpo7pWbmzuURp2qri`, `amount=1000`, `command=PURCHASE`, `currency=USD`, `customer_email=test@gmail.com`, `language=en`, `merchant_identifier=MxvOupuG`, `merchant_reference=Test010` → `94C38AFC7BDAE0114FC8C740EDF12416F22998241CE4B4EA70D5521233A2C882`.
  2. `service_command=TOKENIZATION`, `language=en`, `merchant_identifier=MxvOupuG`, `access_code=SILgpo7pWbmzuURp2qri`, `merchant_reference=MyReference0001` → `7EE560CCD621DA61BFC772F2F1B5849BABDA768F5EE36D4DE67EFA88403E4B99`.
- **Not usable:** the current signature page shows a 68-character "SHA-256" result (a placeholder), and the API pages' sample signatures come without their phrase.
- **What the Day 5 tests use:** both vectors are tests of the client's signature and of `@bawabajs/testing/payfort`. SHA-512, response signatures and feedback are checked against that independent signer only.
- **Still needed:** a SHA-512 example, any response or feedback signature example, and sandbox captures.

## 8. Open questions

| ID | Question |
|---|---|
| APS-01 | Which SHA types the dashboard offers, and how the HMAC variants are computed |
| APS-02 | Whether feedback is signed with the response phrase |
| APS-03 | `maintenance_reference` retry semantics (safe idempotent refund retry?) |
| APS-04 | The feedback retry policy |
| APS-05 | The 302 response conflict noted in the docs |
| APS-06 | Visa's "last decimal is 0" rule in practice for 3-decimal currencies |
| APS-07 | The response-code and status table: the table is read (§5), but APS's samples contradict it, so which field carries the operation's result needs a sandbox |
| APS-08 | The hex case APS accepts for request signatures (its examples use both) |
| APS-09 | Whether capture, void and refund accept `fort_id` alone (the tables mark `merchant_reference` mandatory; the text says either) |

## 9. Validation checklist

- [ ] Open a sandbox account, and enable the SHA type and feedback URLs.
- [ ] Complete an EGP or AED `PURCHASE` through the form POST in a real browser.
- [ ] Capture direct and notification feedback, and reproduce their signatures.
- [ ] Authorize, capture, void and refund; test a refund retry with the same `maintenance_reference`.
- [ ] Reproduce the request signature for each available SHA type.

## 10. Traps

- **Empty values:** empty strings are signed as `name=`; nulls are dropped. Getting this wrong fails silently on optional fields.
- **Phrases:** the request phrase signs; the **response** phrase verifies. Swapping them is a classic bug.
- **Amounts:** amounts are already minor units. Don't multiply by 100 again.
- **Embedding:** the hosted page must not be put in an iframe.
- **Placeholder signatures:** the current APS signature page shows a 68-character "SHA-256" result. Don't test against it; use the legacy examples in §7.

## 11. Sources

- [Signature](https://paymentservices.amazon.com/docs/developer-resources/signature)
- [API reference](https://paymentservices.amazon.com/docs/api)
- [Hosted checkout](https://paymentservices.amazon.com/docs/api/accepting-payments/hosted-checkout)
- [Refund](https://paymentservices.amazon.com/docs/api/managing-payments/refund), [capture](https://paymentservices.amazon.com/docs/api/managing-payments/capture), [void](https://paymentservices.amazon.com/docs/api/managing-payments/void-auth), [check status](https://paymentservices.amazon.com/docs/api/managing-payments/check-status)
- [Webhooks (feedback)](https://paymentservices.amazon.com/docs/managing-payments/tracking-a-payment/webhooks)
- [Payment methods](https://paymentservices.amazon.com/docs/payment-methods/payment-methods-support)
