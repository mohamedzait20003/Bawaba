# @bawabajs/testing

Test helpers for [Bawaba](../../README.md) gateway clients and for your own tests. No secrets needed.

> **Unofficial.** Not affiliated with Paymob, Kashier, Fawry, Geidea, PayTabs, Amazon Payment Services or Tap Payments.

**Status: pre-alpha.** The skeleton is in place:
- `fakeFetch(...)`: answers each request with the next scripted response or error, records every call, and rejects any request that wasn't scripted, so an unexpected retry fails the test;
- `jsonResponse(body, init)`;
- `webhookRequest({ body, headers, query })`: serializes a body once, so the bytes a test signs are the bytes it sends;
- `parseFixture(json)` and `fixtureRequest(fixture)`: read and check a fixture in the [fixtures/README.md](../../fixtures/README.md) format.

Independent test signers, written from each gateway's spec without importing its client:
- `@bawabajs/testing/fawry`: `signFawryNotification(fields, secureKey)` builds a V2 server notification with its `messageSignature`; `fawrySignature` and `fawryNotificationSignedString` expose the recipe; `fawryChargeSignature`, `fawryStatusSignature`, `fawryRefundSignature` and `fawryCancelSignature` sign requests. They refuse the values the Fawry verifier refuses. The recipes are Secondary (Fawry's portal was unreachable), so a test that passes proves a reading of the docs, not Fawry's behaviour.
- `@bawabajs/testing/payfort`: `apsSignature(params, phrase, shaType)` and `apsSignedString(params, phrase)` follow the APS recipe (sorted `name=value` pairs wrapped in the phrase; empty strings kept, nulls dropped); `signApsFeedback(fields, responsePhrase, shaType)` builds a signed JSON feedback body. Its tests reproduce APS's own worked examples.

Scrubbed fixtures and the other gateways' signers arrive on each gateway's build day.

## Licence

MIT
