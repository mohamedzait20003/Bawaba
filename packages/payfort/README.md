# @bawabajs/payfort

A client for the Amazon Payment Services (formerly PayFort) API, part of [Bawaba](../../README.md). It uses Amazon Payment Services's own field names and works without the `bawaba` facade.

> **Unofficial.** Not affiliated with Paymob, Kashier, Fawry, Geidea, PayTabs, Amazon Payment Services or Tap Payments.

**Status: pre-alpha, every operation `beta`.** Built on Day 5 from the APS docs; nothing has run against an APS sandbox yet, so every operation needs `allowBeta: true`.

- `checkout.formFields(params)`: the signed form for the hosted payment page (`PURCHASE` or `AUTHORIZATION`), for the browser to POST. No server call.
- `payments.capture`, `payments.voidAuthorization`, `payments.refund` and `payments.checkStatus`: server-to-server calls, each response verified with the response phrase before use.
- `webhooks.constructFeedback` and `webhooks.inspectFeedback`: transaction feedback, verified from the raw body.
- SHA-256 (checked against APS's own worked examples) and SHA-512. The HMAC variants are not supported yet.

## Entry points

| Entry | Purpose |
|---|---|
| `@bawabajs/payfort` | The client |
| `@bawabajs/payfort/webhooks` | Webhook verifiers, usable without a client instance |

## Specification

[docs/specifications/gateways/payfort.md](../../docs/specifications/gateways/payfort.md) is the source of truth for this package.

## Licence

MIT
