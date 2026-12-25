# @bawabajs/payfort

## 0.1.0

### Minor Changes

- 1d74baa: Add the Amazon Payment Services client, with every operation `beta`: the signed hosted-checkout form for `PURCHASE` and `AUTHORIZATION`, and `payments.capture`, `voidAuthorization`, `refund` and `checkStatus`, each response verified with the response phrase before use. Failures inside HTTP 200 responses throw an `ApiError` subclass and keep the idempotency claim; uncertain, pending and on-hold results throw `OutcomeUnknownError`. `constructFeedback` and `inspectFeedback` verify transaction feedback from the raw body. SHA-256 signing reproduces APS's own worked examples; SHA-512 is also supported. Add `@bawabajs/testing/payfort`, an independent APS signer for tests, and `assertNoCardData` in core, now shared by the Fawry client.

### Patch Changes

- Updated dependencies [8fc92c2]
- Updated dependencies [6eb5cf1]
- Updated dependencies [aa90da1]
- Updated dependencies [1d74baa]
  - @bawabajs/core@0.1.0
