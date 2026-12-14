# @bawabajs/fawry

A client for the FawryPay API (Egypt), including PayAtFawry reference codes, part of [Bawaba](../../README.md). It uses Fawry's own field names and works without the `bawaba` facade.

> **Unofficial.** Not affiliated with Paymob, Kashier, Fawry, Geidea, PayTabs, Amazon Payment Services or Tap Payments.

**Status: pre-alpha, every operation `beta`.** The client is written from secondary sources: Fawry's developer portal could not be reached, and no Fawry sandbox has been used yet. Nothing here is proven against Fawry. Every operation needs `allowBeta: true`.

```typescript
import { Fawry } from "@bawabajs/fawry";

const fawry = new Fawry({ merchantCode, secureKey, mode: "staging", allowBeta: true });

const charge = await fawry.charges.create(
  { merchantRefNum: "order_8731", paymentMethod: "PAYATFAWRY", amount: 250, customerProfileId: "cust_1" },
  { idempotencyKey: "charge:order_8731" },
);

const notification = await fawry.webhooks.constructNotification({ rawBody }); // V2 only; act on notification.signed
```

| Operation | Level |
|---|---|
| `charges.create` (`PAYATFAWRY` only) | `beta` |
| `payments.status` | `beta` |
| `refunds.create` | `beta` |
| `orders.cancelUnpaid` | `beta` |
| `webhooks.constructNotification` (V2) | `beta` |
| Cards, wallets, hosted checkout, capture | unsupported |

- **Signatures** are computed by the client (`sha256Hex(fields + secureKey)`), with amounts written to exactly 2 decimals. An amount that would need rounding is refused before anything is sent.
- **Failures inside HTTP 200** (`statusCode` other than 200) throw an `ApiError` subclass that keeps the raw body. The idempotency claim stays held, so reconcile before retrying.
- **Money-moving calls are never retried.**

## Entry points

| Entry | Purpose |
|---|---|
| `@bawabajs/fawry` | The client |
| `@bawabajs/fawry/webhooks` | `constructNotification` and `inspectNotification`, usable without a client instance |

## Specification

[docs/specifications/gateways/fawry.md](../../docs/specifications/gateways/fawry.md) is the source of truth for this package.

## Licence

MIT
