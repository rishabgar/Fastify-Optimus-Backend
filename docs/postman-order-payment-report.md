# Optimuskart API regression and order/payment audit

## Results

| Run | Requests | Assertions passed |
| --- | ---: | ---: |
| General HTTP contract and production route registration | 507 | 1,013 / 1,014 |
| Stateful order, payment, refund, and favourites scenarios | 106 | 270 / 272 |
| Total Postman run | 613 | 1,283 / 1,286 |

Newman had zero transport errors. All three order and refund regression cases passed. The historical run exited with code 1 because three assertions failed across two executions of the favourites validation case. [Current retest](./postman-commerce-report.md)

All 35 database assertions passed. These verify stock, reservations, cart cleanup, archive state, payments, reward amounts, gateway event outcomes, and the number of simulated provider submissions. The repository test suite passed 316 tests with one skipped integration suite. That suite was then run separately against the disposable replica set and passed all eight child scenarios, including concurrent placement and legacy replays. There is no repository lint script.

## Evidence

- [Saved response bodies and assertions](./postman-regression-latest-responses.json)
- [General API regression collection](./optimuskart-api-regression.postman_collection.json)
- [Stateful order and payment Postman collection](./optimuskart-order-payment.postman_collection.json)
- [Cashfree sandbox walkthrough and collection](./cashfree-easy-split.md)

The contract target runs the actual Fastify routing, authentication, parsing, validation, and error handlers. A deliberate HTTP 501 marks the handler boundary for routes that require fixtures. The stateful target runs the application handlers and uses a freshly seeded MongoDB replica set. Its Cashfree transport is simulated. The response capture records bodies, HTTP status, timing, cache control where set, and assertion results. Session identifiers, OTPs, and credential fields are redacted.

## Findings and fixes

| API and case | Expected | Before the fix | Change |
| --- | --- | --- | --- |
| `POST /orders` with longitude 181 | 400 | 500 | Fastify validates the longitude and latitude ranges. Checkout also validates coordinates read from saved addresses. [Order schema](../src/modules/order/order.schema.js#L2) |
| `POST /orders` with a reused key and a changed payment method | 409 | 201 with the original COD order | Placement compares the request fingerprint on active and archived orders, including after a concurrent placement. [Order service](../src/modules/order/order.service.js#L376) |
| `POST /payments/admin/orders/:order_id/refunds` with a reused key and a changed amount | 409 | 200 with the original 500-paise refund | Refund approval checks the request fingerprint before submitting or resuming the refund. [Refund service](../src/modules/payment/payment-refund.service.js#L135) |
| `GET /shopFavourites` with `distance=1e309` | 400 | 501 at the contract boundary, and 200 against the seeded backend | The route now rejects non-finite query values before numeric coercion. [Favourites validator](../src/modules/shop-favourite/shop-favourite.validator.js#L5) |

For order and refund clients, reuse a key when retrying the same request. Generate a new key for a changed request. New records support a full payload comparison. Older records use the payment method for orders and the stored scope, goodwill, and item-scope fee amount for refunds because the original payload was not stored.

## Rerun locally

Run from the repository root with the application's dependencies installed. The following commands install the Postman runner and MongoDB test harness into a temporary directory and run both collections. The MongoDB harness downloads a binary on its first run. Both targets listen only on loopback. The stateful tests use disposable users, signing keys, provider data, and databases. They load neither `.env` nor `.env.local`.

```powershell
$postmanTools = Join-Path $env:TEMP 'optimuskart-postman-tools'
npm.cmd install --prefix $postmanTools --no-save newman@6.2.3 mongodb-memory-server-core
$env:POSTMAN_NEWMAN_MODULE = Join-Path $postmanTools 'node_modules/newman'
$env:POSTMAN_MONGO_MODULE = Join-Path $postmanTools 'node_modules/mongodb-memory-server-core'
$env:MONGOMS_VERSION = '8.0.12'
$env:MONGOMS_DOWNLOAD_DIR = Join-Path $postmanTools 'mongodb'
node docs/run-postman-regression.js
```

Newman runs the saved Postman assertions locally. The runner refreshes the generated stateful collection and the response capture. It exits with code 1 if any assertion, database invariant, or order integration check fails. The general collection can also be imported into Postman and run using the existing [contract server instructions](./postman-api-testing.md#run-the-http-contract).

## Coverage limits

- Real Cashfree hosted checkout, outbound provider credentials, ngrok webhook delivery, seller KYC and bank verification, split submission, bank settlement, disputes, and provider-originated refund callbacks need a configured sandbox and the relevant account capabilities.
- The fixture suite exercises COD and online delivery, payment failures and captures, order rejection and cancellation, and exceptional delivery-fee refunds. Different deployment environments, provider timeouts and malformed responses across every operation, pending or failed refunds, full order refund with stock recovery, multi-vendor refund reversals, and a prolonged outage were not exercised end to end through Postman.
- The replica-set integration suite adds service-level concurrency, stock-edit races, coupon proration after partial rejection, pickup expiry, refreshed OTPs, zero-balance checkout, expired checkout session renewal, gateway reconciliation, and duplicate payment capture. The complete combinatorial matrix for these workflows was not enumerated.
- Broader API requests exercise validation and route registration. Most successful database-backed profile, onboarding, product catalogue, upload, and coupon-management scenarios remain outside this run. Load, long-duration, restart recovery, and production-data testing were outside this pass.
