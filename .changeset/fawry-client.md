---
"@bawabajs/core": minor
"@bawabajs/testing": minor
"@bawabajs/fawry": minor
---

Add the Fawry client, with every operation `beta`: PayAtFawry `charges.create`, `payments.status`, `refunds.create` and `orders.cancelUnpaid`, signed with SHA-256 and the secure key appended, with amounts written to exactly 2 decimals. Failures inside HTTP 200 responses throw an `ApiError` subclass and keep the idempotency claim. `constructNotification` and `inspectNotification` verify V2 server notifications from the raw body and refuse V1 (MD5) notifications. Add `@bawabajs/testing/fawry`, an independent Fawry notification signer for tests, and `assertServerRuntime` in core, which refuses to run a client with secret keys in a browser.
