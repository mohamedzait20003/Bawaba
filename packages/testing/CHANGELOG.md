# @bawabajs/testing

## 0.1.0

### Minor Changes

- 8fc92c2: Complete the core: idempotency claims with an in-memory store (an unknown outcome keeps the claim; a 4xx releases it), capability levels with the beta gate, webhook input helpers that take the raw body and verify before parsing, redaction of secrets and personal data (error headers and bodies no longer appear when an error is logged), and the conformance suite at `@bawabajs/core/conformance`. Add the `@bawabajs/testing` skeleton: `fakeFetch`, `jsonResponse`, `webhookRequest` and `parseFixture`.
- aa90da1: Add the Fawry client, with every operation `beta`: PayAtFawry `charges.create`, `payments.status`, `refunds.create` and `orders.cancelUnpaid`, signed with SHA-256 and the secure key appended, with amounts written to exactly 2 decimals. Failures inside HTTP 200 responses throw an `ApiError` subclass and keep the idempotency claim. `constructNotification` and `inspectNotification` verify V2 server notifications from the raw body and refuse V1 (MD5) notifications. Card data is refused at any depth. Add `@bawabajs/testing/fawry`, independent Fawry notification and request signers for tests. Add `assertServerRuntime` in core, which refuses to run a client with secret keys in a browser window or a browser worker. `runIdempotent` now releases the claim when the caller's signal aborts while the key is being claimed.
- 1d74baa: Add the Amazon Payment Services client, with every operation `beta`: the signed hosted-checkout form for `PURCHASE` and `AUTHORIZATION`, and `payments.capture`, `voidAuthorization`, `refund` and `checkStatus`, each response verified with the response phrase before use. Failures inside HTTP 200 responses throw an `ApiError` subclass and keep the idempotency claim; uncertain, pending and on-hold results throw `OutcomeUnknownError`. `constructFeedback` and `inspectFeedback` verify transaction feedback from the raw body. SHA-256 signing reproduces APS's own worked examples; SHA-512 is also supported. Add `@bawabajs/testing/payfort`, an independent APS signer for tests, and `assertNoCardData` in core, now shared by the Fawry client.

### Patch Changes

- Updated dependencies [8fc92c2]
- Updated dependencies [6eb5cf1]
- Updated dependencies [aa90da1]
- Updated dependencies [1d74baa]
  - @bawabajs/core@0.1.0
