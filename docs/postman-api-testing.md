# Optimuskart API regression tests

Open [Optimuskart API Regression in My Workspace](https://www.postman.com/collection/26074268-73d5fa37-1d7f-4392-a92c-6f4929e9232c) or import the [collection file](./optimuskart-api-regression.postman_collection.json). The 597 saved requests were mapped from 90 explicit Fastify method/path registrations with development routes, Easy Split, and refund administration enabled. Fastify's automatic HEAD routes are excluded.

## Results

| Run | Target | Result |
| --- | --- | --- |
| HTTP contract and Production registration | Two loopback Fastify instances | 507 HTTP requests, zero transport errors, and 1,013 of 1,014 assertions passed. Newman exited with code 1. |
| Repository tests | Local Node test runner with a disposable JWT secret | 316 passed. The MongoDB replica-set integration test was skipped in this run. |
| Repository order integration | Disposable MongoDB 8.0 replica set and a simulated Cashfree client | All seven scenarios passed, including duplicate delivery completion, refund replay, repeated pickup expiry, stock reservation races, and duplicate payment capture. |
| Selected seeded examples | Local Fastify and a disposable MongoDB 8.0 replica set | 15 requests, 30 of 30 assertions passed. The run repeated the favourite add, then checked that a single row existed and cart changes left stock unreserved. |

In this historical run, **GET /shopFavourites | querystring distance above maximum** passed validation and reached the contract server's fixture boundary, which returned 501. The route now rejects non-finite query parameters with HTTP 400. [Current retest](./postman-commerce-report.md)

## Saved HTTP responses

The [response capture](./postman-api-responses.json) contains 533 observed responses from the capture run. It records the saved request name, URL template, HTTP status, content type, timing, JSON body, and assertion results. It includes 507 contract responses and 26 responses from a disposable MongoDB fixture backend. Across both runs, 1,063 of 1,066 assertions passed.

The historical database-backed request for an out-of-range favourites distance returned HTTP 200. Its status and envelope assertions both failed.

## Run the HTTP contract

Run these commands from the repository root with the backend dependencies installed. Start one listener per terminal. The listeners bind to loopback, use disposable JWT signing secrets, and disable MongoDB and outbound Cashfree calls.

```powershell
node docs/postman-contract-server.js
node docs/postman-contract-server.js production
```

Create a local Postman environment using the two listeners' printed URLs and the four role tokens from the first listener. Set `base_url`, `production_base_url`, `customer_token`, `seller_token`, `admin_token`, and `delivery_partner_token`. The default ports are 3100 and 3101. Run **HTTP contract** followed by **Production registration**. Restarting the contract listener invalidates its previous tokens.

To run both folders from PowerShell with Newman, paste the first listener's JSON line at the prompt. This supplies the disposable role tokens for one run.

```powershell
$contract = Read-Host 'Paste the contract listener JSON' | ConvertFrom-Json
$runVariables = @('--env-var', "base_url=$($contract.base_url)")
foreach ($role in 'customer', 'seller', 'admin', 'delivery_partner') {
  $key = "${role}_token"
  $runVariables += @('--env-var', "$key=$($contract.tokens.$key)")
}
npx --yes newman run docs/optimuskart-api-regression.postman_collection.json --folder 'HTTP contract' --folder 'Production registration' @runVariables
```

The first listener runs the real Fastify routes, authentication hooks, request parsers, validators, and error handlers. For health and unsigned webhook rejection it also runs the endpoint handler. For other known routes, a request that reaches the handler boundary receives 501. An unexpected 501 in a rejection case means the request passed the preceding guards and validation. The production listener sets the production route profile and disables Easy Split, so it checks both development gating and feature gating.

## Coverage

| API area | Saved HTTP checks | Cases requiring data or a provider |
| --- | --- | --- |
| Health and routing | Public health payload, unknown route envelope, conditional route absence | Dependency health and startup failures |
| Auth and users | Malformed JSON, required fields, email and phone formats, missing or invalid bearer credentials | Duplicate identities, optional-email signup, expired Firebase tokens, seller signup rollback, account deletion |
| Products, categories, shops, and shop types | Role guards where registered, ObjectIds, coordinate bounds, catalog search, sorting, pagination, category scope | Common override and master fallback, individual product isolation, active/deleted filters, response projections, seller ownership |
| Favourites and cart | Customer role checks, coordinate pairing, server-controlled favourite identity, invalid IDs, quantity boundaries | Duplicate favourites, cross-user access, unavailable variants, stock changes, price snapshots |
| Coupons | Admin and customer roles, campaign body rejects, list filters, coupon IDs | Expiry, first orders, minimum spend, assignment caps, simultaneous redemption, rollback, reuse rules |
| Orders and fulfilment | Role checks, ID and pagination validation, request parsing, payment method, OTP and earnings input boundaries | State transitions, ownership, reservation races, OTP retry and expiry, payment-dependent cancellation, archive consistency, reward deduplication |
| Cashfree, refunds, and settlement | Role checks, request and ID validation, missing webhook signature, body limit, feature registration | Provider timeouts and retries, event replay, amount mismatches, refund reconciliation, settlement schedules, ledger consistency |
| Uploads | Authentication, malformed JSON, content-type input checks | Presign configuration, URL expiry, actual object-store upload |

Each HTTP check asserts the expected status and JSON response envelope. The health check also asserts the exact data payload. Data-dependent cases in the table need separate fixture runs.

## Run seeded examples

Point `base_url` at an isolated test backend. Use local Postman environment values for JWTs and the IDs, credentials, and request data each example references. Set `run_fixture_examples` to `true` and run the requests individually in the order required by their fixtures. For example, an order must exist before checking its status, and a pickup OTP requires an accepted and packed shop order. The seeded folder contains mutations and is disabled by default. The completed subset covered profile reads and updates, shop types, shop and product details, favourites, cart, checkout preview, and order and coupon lists. The other seeded examples still require their corresponding fixtures.

Use a disposable MongoDB replica set for multi-document workflows, Firebase test credentials for phone and seller account flows, and Cashfree sandbox credentials for provider-backed payment actions. Use the [Cashfree walkthrough](./cashfree-easy-split.md) and its [ordered Postman collection](./optimuskart-cashfree.postman_collection.json) for the provider workflow. The collection stores variable names for secrets and fixture IDs.
