# @bawabajs/core

## 0.1.0

### Minor Changes

- 8fc92c2: Complete the core: idempotency claims with an in-memory store (an unknown outcome keeps the claim; a 4xx releases it), capability levels with the beta gate, webhook input helpers that take the raw body and verify before parsing, redaction of secrets and personal data (error headers and bodies no longer appear when an error is logged), and the conformance suite at `@bawabajs/core/conformance`. Add the `@bawabajs/testing` skeleton: `fakeFetch`, `jsonResponse`, `webhookRequest` and `parseFixture`.
- 6eb5cf1: Add the core foundations: error classes with stable codes, exact money conversion, byte encoding, Web Crypto hashing and HMAC with a constant-time compare, and the `request()` pipeline, which retries reads at most twice and never retries a mutation.
- aa90da1: Add the Fawry client, with every operation `beta`: PayAtFawry `charges.create`, `payments.status`, `refunds.create` and `orders.cancelUnpaid`, signed with SHA-256 and the secure key appended, with amounts written to exactly 2 decimals. Failures inside HTTP 200 responses throw an `ApiError` subclass and keep the idempotency claim. `constructNotification` and `inspectNotification` verify V2 server notifications from the raw body and refuse V1 (MD5) notifications. Card data is refused at any depth. Add `@bawabajs/testing/fawry`, independent Fawry notification and request signers for tests. Add `assertServerRuntime` in core, which refuses to run a client with secret keys in a browser window or a browser worker. `runIdempotent` now releases the claim when the caller's signal aborts while the key is being claimed.
