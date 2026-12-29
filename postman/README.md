# Optimuskart Postman collection

Import [Optimuskart.postman_collection.json](./Optimuskart.postman_collection.json) in Postman. It's a single-file Postman Collection v2.1 export organized by feature. Each endpoint folder contains a successful request and runnable edge cases. The successful request also contains the saved examples for that endpoint, including the error responses.

See the [delivery partner API reference](../DELIVERY_PARTNER_API.md) for authentication, workflow, parameters, and response examples.

## Run against a test deployment

1. Set `baseUrl` to a disposable Optimuskart instance. The default is `http://localhost:3000`. Fill in the collection variables for the role tokens and fixture IDs used by the folder you want to run. Fill in credentials locally in Postman. The export ships with empty token, password, bank, and signing fields.
2. Set `runMutations` to `true` to run successful writes or the duplicate-shop-type case. The collection ships with those requests skipped by default. Some cases depend on a preceding request or seeded state. The duplicate cases need an existing record. Cart stock cases assume fewer than 999,999 units. Order acceptance, packing, pickup, cash collection, online payment, cancellation, and refunds each need an order in the corresponding state. Run those folders against independently seeded fixtures. Use a fresh idempotency key for a new operation and the same key for an intentional replay.
3. `enableDevToken` controls `POST /auth/dev/token` and expects the server's development environment. Set `enableEasySplit` to `true` for seller payment account and settlement requests when `CASHFREE_EASY_SPLIT_ENABLED=true` on the server. Set `enableRefunds` to `true` when Easy Split is enabled and the admin is allowlisted through `CASHFREE_REFUND_ADMIN_IDS`.
4. Use Cashfree sandbox signatures for the exact webhook bodies. The success example acknowledges and ignores a signed fixture event. The signed malformed JSON case uses its own signature. Use Firebase test-user tokens and synthetic KYC data for the relevant scenarios.

## What was verified locally

- The collection covers **114 canonical method-and-path combinations**, including automatically registered HEAD methods. Trailing-slash aliases are listed once. The generator compares the collection routes to the fully enabled Fastify app.
- The generator ran all **473 requests** over HTTP against a loopback Fastify server, including **348 error cases**, and executed **967 response assertions** using the collection's Postman test scripts. Coverage includes HTTP statuses, response envelopes, selected required fields, cache headers, and empty HEAD bodies.
- The application uses synthetic service results or in-memory repositories in this run. Saved responses marked **fixture-backed** are HTTP responses captured with those dependencies. The webhook checks use the real signature verifier with an ephemeral test secret. MongoDB transactions, live Firebase verification, S3 uploads, Cashfree payment execution and settlement were outside the local run.

Regenerate the collection or confirm the checked-in export still matches the current app:

```powershell
node postman/build-collection.js
node postman/build-collection.js --check
```
