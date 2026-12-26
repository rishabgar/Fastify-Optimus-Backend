# Optimuskart database-backed commerce retest

The Postman suite used Fastify’s real handlers and a local MongoDB 8.0.12 replica set backed by the `mongod` process. It created a temporary database and signed in fixture users. Cashfree HTTP responses, Firebase phone claims, and storage credentials were synthetic. The fixture database and its records were removed at the end of the run.

## Results

| Measure | Result |
| --- | ---: |
| Business flows exercised | 18 |
| Registered method/path combinations exercised with a 2xx response | 90 / 90 |
| Saved Postman requests | 876 |
| Saved Postman assertions passed | 1,878 / 1,878 |
| Database checks passed | 85 / 85 |
| Replica-set integration scenarios passed | 8 / 8 |

All 90 registered routes were exercised on the database-backed development profile. The total also includes 18 production-profile route checks. There were zero transport failures or failed assertions.

## Flows covered

1. **Account lifecycle** — Admin signup and login, three seller signups with their first shops, three customer signups including an optional-email case, duplicate phone rejection, development token, delivery-partner phone verification and signup, profile reads, edits, and deletion.
2. **Shop types, categories, and shops** — Admin shop-type and category operations, category deletion and restoration, seller and public discovery, shop ownership, and the development shop create/update/delete lifecycle.
3. **Product catalogue** — Admin master creation, common and individual seller listings, public detail and discovery, own seller product update and deletion.
4. **Shop favourites** — Add, repeat add, list, update a note, remove, and distance validation.
5. **Cart** — Add, update quantity, read, remove, and confirm that building several carts does not reserve inventory.
6. **Coupon campaign** — Create, read, list, update, activate, delete, and query assigned coupons.
7. **Upload preparation** — Generate a scoped, 60-second presigned URL using local fixture credentials.
8. **Seller payment accounts** — Register bank details for all three sellers, reject a mismatched phone, update and read masked details, and upload sample KYC documents to the simulated provider.
9. **Single-shop COD** — Place, reserve, accept, pack, assign, pick up, verify OTP, collect the exact balance, replay the collection, complete delivery, and archive.
10. **Single-shop online** — Place and fulfil, create and reuse a session, check failed payment and amount mismatch, verify a signed capture, suppress duplicate events, and archive.
11. **Order failure and reversal paths** — Checkout with unavailable inventory, ownership checks, invalid address, cancellation, seller rejection, duplicate actions, and OTP lockout and refresh.
12. **Refund approval** — Permission gate, COD refusal, exceptional online delivery-fee refund, amount cap, identical replay, and changed-amount rejection.
13. **One customer, three shops, COD** — One parent order containing three independently owned shop legs, one rider, one final customer OTP, one cash payment of ₹630, three seller obligations, and one archived order.
14. **One customer, three shops, online** — The same three-shop fulfilment at ₹630 through one payment session and one verified capture. Payment and delivery were blocked until the final pickup. The duplicate capture was ignored.
15. **Three customers, one SKU, three units** — Concurrent independent Postman checkouts all succeeded. Three separate COD payments and delivered orders were recorded. Inventory finished at zero physical, zero available, and zero reserved.
16. **Three customers, one SKU, two units** — Two concurrent checkouts succeeded and one returned `409`. The losing customer kept the cart. Cancelling one winning order released a unit, and the losing customer retried with the same key and succeeded. Cancelling the remaining test orders restored both units and created no payment.
17. **Easy Split and settlement reconciliation** — Submitted three seller shares once to the simulated Cashfree transport, processed signed settlement events and their replays, reconciled the three credits into MongoDB, and verified the seller-facing settlement and obligation responses. The test invokes the real service workers directly and advances fixture reconciliation jobs after checking their normal delay.
18. **Coupon checkout lifecycle** — Created campaigns, assigned them through the application service, rejected a first-order coupon for a returning customer, verified reservation on placement and release on cancellation, then delivered the discounted retry and verified the coupon could not be used again. MongoDB checks validate each transition and the resulting inventory.

## Scope and limits

- The suite inventories registered routes from Fastify, excluding automatic HEAD methods. `requests` counts matching responses, `pastValidation` counts requests that reached the handler boundary, and `successful` counts 2xx responses. Counts and response bodies are saved per run.
- External Cashfree charges, bank verification, payout settlement and callbacks, Firebase phone delivery, and actual object storage uploads require configured sandbox services. Their live behavior was not verified in this retest.
- Coverage is by API route and the listed flows. The run does not enumerate every input combination, long-running outage, race timing, or production-only infrastructure behavior.

## Findings

| Check | Result | Cause |
| --- | --- | --- |
| `GET /shopFavourites` with an overflowing `distance` | Both database-backed cases now return the expected HTTP 400. | Non-finite query values are rejected before numeric coercion. [Favourites validator](../src/modules/shop-favourite/shop-favourite.validator.js#L5) |

The saved successful responses also contain Mongoose `createdAt` or `updatedAt` fields on several seller catalogue, admin category, shop management, and coupon operations. The project rule permits these fields only where a response contract explicitly requests them.

Code review flagged the cart item deletion route. It passes a client-supplied `user_id` to the service without an authenticated ownership check. The Postman flow exercised deletion of the fixture customer’s own item. [Cart routes](../src/modules/cart/cart.routes.js#L44) · [Cart controller](../src/modules/cart/cart.controller.js#L27)

## Evidence and rerun

- [Complete Postman collection with observed response examples](./optimuskart-full-retest.postman_collection.json)
- [Response bodies, assertions, route inventory, and MongoDB checks](./postman-commerce-responses.json)
- [Additional Postman requests](./optimuskart-commerce.postman_collection.json)
- [Existing order and payment regression collection](./optimuskart-order-payment.postman_collection.json)
- [Existing full API contract collection](./optimuskart-api-regression.postman_collection.json)

Use the temporary tool installation described in the [Postman regression runbook](./postman-order-payment-report.md#rerun-locally), then run `node docs/run-postman-commerce.js`. The runner provisions the isolated MongoDB database, runs the suites in order, and saves each response. It launches the three checkout requests concurrently for each inventory case. The exported collection holds the requests and assertions, while the runner provisions the required fixture state and controls concurrency.
