# Cashfree Easy Split implementation status

## Order and payment architecture

Checkout reserves stock and coupons and writes a single order with embedded shop orders. Only shops that make it through pickup are included when the payment link is created. Online capture is verified through the existing Cashfree webhook or provider API. Delivery completion verifies the customer OTP and confirmed payment, finalizes stock and rewards, and archives the order while preserving the parent and shop order IDs.

Seller earnings stay in `order.shop_orders[].seller_earning` and move into `order_history` with the order. Configure `PLATFORM_COMMISSION_PCT` at startup. The default is `0`, and the accepted range is 0 to 100. New order commission and seller earnings use paise internally and remain rupee numbers in existing API responses. Historical commission snapshots are preserved.

## Implemented endpoints

The new endpoints require a seller JWT and derive the seller ID from it. Account mutations additionally require a Firebase phone ID token from the same phone number, with an authentication time within five minutes. POST uses a durable server-generated idempotency key scoped to the seller's registration. PATCH requires an `Idempotency-Key` UUID. Retry a PATCH with the same key and the same body.

| Method and path | Result |
| --- | --- |
| `POST /seller/payment-account` | Register or retrieve the seller's Cashfree vendor. |
| `GET /seller/payment-account` | Read Cashfree vendor activation, masked bank information, available KYC document statuses, and the settlement schedule ID. |
| `PATCH /seller/payment-account` | Send new bank details, supported KYC fields, or both to Cashfree. |
| `POST /seller/payment-account/documents` | Send a supported KYC document as JSON with `firebase_id_token`, `doc_type`, and `file_base64`. Uses an `Idempotency-Key` UUID and accepts PDF, JPEG, or PNG up to 2 MB. |
| `GET /seller/settlements?page=1&limit=20` | List verified provider settlement summaries and available UTRs. Monetary fields use paise. |
| `GET /seller/settlement-obligations?page=1&limit=20` | List seller obligations recorded at delivery. Monetary fields use paise. |
| `POST /payments/admin/orders/:order_id/refunds` | Approve and submit an exceptional refund. Requires an allowlisted admin and an `Idempotency-Key` UUID. |
| `GET /payments/admin/orders/:order_id/refunds/:refund_id` | Read or reconcile an approved refund from Cashfree. Requires an allowlisted admin. |

Example registration request using placeholders:

```json
{
  "firebase_id_token": "fresh-firebase-phone-id-token",
  "name": "Example Vendor",
  "email": "vendor@example.test",
  "bank": {
    "account_number": "123456789012",
    "account_holder": "Example Vendor",
    "ifsc": "ABCD0123456"
  },
  "kyc_details": { "account_type": "INDIVIDUAL", "pan": "ABCDE1234F" }
}
```

Example pending registration response:

```json
{
  "status": "success",
  "message": "Request successful",
  "data": {
    "cashfree_vendor_id": "ok_development_507f1f77bcf86cd799439011",
    "status": "IN_BENE_CREATION",
    "bank_account_last_four": "9012",
    "settlement_schedule_id": 1
  }
}
```

The account's `status` comes from Cashfree. `IN_BENE_CREATION` means activation is pending. Reading the account refreshes details from Cashfree. The result can include document type and status. It excludes PAN values, full bank details, and secret credentials. Bank verification is requested on creation and bank updates. A separate bank verification result still needs implementation. KYC files pass to Cashfree through its multipart endpoint without local persistence.

The existing `POST /payments/cashfree/webhook` verifies signatures before processing raw-body events. Payment success retains the existing capture workflow. Provider payment failures are recorded per Cashfree transaction ID while the buyer can retry the same checkout. Vendor status events update the account status snapshot. Settlement events update the seller's consolidated provider record. Refund events use Cashfree's Get Refund API to confirm the original payment, amount, refund status, and applicable vendor debits.

## Cancellation and refund policy

`PATCH /orders/:order_id/cancel` preserves the order transition rules. Paid orders go through customer care, and a pending online payment linked to a Cashfree attempt blocks cancellation while it is being verified. Zero-payable orders follow the existing pre-delivery cancellation rules. Cancellation releases reserved stock and coupon usage where the existing workflow permits it. Customer cancellation never submits a Cashfree refund.

For an entire paid order cancelled before delivery or an entirely failed delivery, the admin submits `scope: "entire_order_cancelled"` or `scope: "delivery_failed"`. The refund uses the remaining item amounts and the remaining captured parent-order delivery fee. If goods have been picked up, `stock_recovered: true` certifies physical recovery. After verified full refund and recovery, the existing cancellation transaction releases inventory and archives the order. Without recovery confirmation, the paid order remains blocked from delivery and requires customer-care inventory follow-up.

Successful delivery retains the delivery fee for item and shop refunds. A permitted administrator may explicitly approve an exceptional partial or full fee refund by providing the amount in paise and a separate reason. Fee refunds are limited to the captured fee across the entire parent order. Seller earnings and delivery partner earnings remain independent. For example, request `POST /payments/admin/orders/:order_id/refunds` with the idempotency header and:

```json
{
  "reason": "Customer care approved delivery fee compensation",
  "scope": "items",
  "delivery_fee_refund_paise": 500,
  "delivery_fee_exception_reason": "Delivery arrived outside the promised window"
}
```

For merchandise refunds, send `items` entries with `shop_order_id`, `item_id`, and `quantity`. The backend derives the amount from the original payment snapshot and records the affected seller adjustment separately. Optional `goodwill_paise` is platform-funded and still capped by the remaining captured merchandise balance. The Cashfree API flow requires an online Cashfree capture. Zero-payable orders have no monetary refund. COD refunds need an approved cash refund process.

## Storage and migrations

- `seller_payment_account` stores one Cashfree vendor mapping per seller and environment, with a registration key and the last webhook status. Cashfree owns bank and KYC details.
- `payment.seller_funding` snapshots final payable, captured delivery fee, coupon cost, price protection, and seller-grouped shop and item amounts in paise. New online attempts and COD captures store the snapshot when the feature is enabled. `payment.gateway.captured_at` stores the verified provider completion time used by the split window.
- `seller_obligation` stores an obligation per delivered shop order in the delivery transaction. The original paid quote reserves its captured delivery fee. The remaining customer funds are allocated by seller earnings, with paise remainders assigned deterministically. A customer's shortfall is recorded as platform funding, and the shop's original earning is preserved.
- `seller_split` stores idempotent post-delivery submission jobs and their provider outcome. `seller_settlement` stores the latest state of each verified batch, and `seller_settlement_allocation` links reconciled bank credits to individual shop orders. Seller reporting excludes reversed batches from the settled total and includes verified refund adjustments when calculating outstanding amounts.
- `payment_refund` stores the approval, immutable amount and item allocation, delivery fee amount, gateway reference, and success state. It locks the captured payment when a refund is approved or finalized. `order.refund_pending` blocks delivery while an approved refund is unresolved. A full refund of an archived order updates the payment record and leaves the order earnings snapshot available for reporting.

Deploy the code and build the declared MongoDB indexes before enabling the feature. Use a MongoDB replica set for delivery transactions. Existing order and payment documents need no rewrite. Historical obligations should be reconciled against seller earnings and provider records before any separate backfill. No active or historical order is marked settled by enabling this feature, and the existing seller earnings response remains compatible.

## Configuration and rollout gates

The seller-account and settlement APIs and the delivery obligation recording are gated by `CASHFREE_EASY_SPLIT_ENABLED=false`. Enable first with sandbox credentials and `FIREBASE_PROJECT_ID`. The existing Cashfree profile is reused. Vendor calls use the documented `2026-01-01` API version. `CASHFREE_VENDOR_SETTLEMENT_SCHEDULE_ID=1` requests T+1 at 11 AM on banking working days, subject to Cashfree approval. Merchant Postpaid must be enabled commercially in Cashfree. `CASHFREE_REFUND_ADMIN_IDS` is a comma-separated list of existing authorized users with the admin role. The refund routes are disabled when this list is empty.

Set `CASHFREE_SPLIT_AFTER_PAYMENT_WINDOW_MINUTES` only after Cashfree approves a post-payment split window for the account. Leaving it blank disables submission. The worker sends customer-funded shares after OTP-verified delivery and after the documented two-minute minimum. It waits for active vendors and flags expired windows, unexpected splits, refunds, and disputes for review. A submission does not confirm bank settlement. Verified settlement batches are reconciled after the documented 15-minute delay.

Platform-funded credits, COD proceeds, and zero-payable obligations remain outstanding until an approved Cashfree credit or other funding workflow can be verified. Cashfree documents balance credits, which depend on the merchant funding balance and account capability. A platform-only refund after a vendor split requires a confirmed merchant-only Cashfree path. It stays blocked to avoid debiting a seller for delivery fees or goodwill. Unmatched provider settlement rows, historical payments missing immutable item allocations, duplicate captures handled by provider auto-refund, and COD cash refunds require separate reconciliation. The repository has no customer return APIs.

## Cashfree references

- [Create Vendor](https://www.cashfree.com/docs/api-reference/payments/latest/easy-split/create-vendor)
- [Update Vendor Details](https://www.cashfree.com/docs/api-reference/payments/latest/easy-split/update-vendor-details)
- [Split After Payment](https://www.cashfree.com/docs/api-reference/payments/latest/easy-split/split-after-payment)
- [Settlement summaries and signatures](https://www.cashfree.com/docs/payments/split/webhooks)
- [Vendor settlement schedule](https://www.cashfree.com/docs/payments/split/settlements/standard)
- [Cashfree billing configuration](https://www.cashfree.com/docs/payments/split/billing/configuration)
- [Vendor balance adjustments](https://www.cashfree.com/docs/payments/split/vendor/balance/adjust)
- [Create Refund](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/create-refund)
- [Refund webhooks](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/webhooks)

## Files changed

Application and configuration changes are in `app.js`, `.env.example`, and `README.md`.

- Orders: `src/modules/order/index.js`, `order.logic.js`, `order.logic.test.js`, `order.model.js`, `order.service.js`, and `order.integration.test.js`.
- Payments: `src/modules/payment/index.js`, `cashfree.client.js`, `payment.controller.js`, `payment.routes.js`, `payment.service.js`, `payment.model.js`, `payment-event.model.js`, and `online-payment.service.js`.
- New payment files: `payment-refund.logic.js`, `payment-refund.logic.test.js`, `payment-refund.model.js`, `payment-refund.repository.js`, `payment-refund.schema.js`, `payment-refund.service.js`, `seller-funding.js`, and `seller-funding.test.js` in `src/modules/payment/`.
- New seller payment account files: `index.js`, `seller-payment-account.config.js`, `seller-payment-account.controller.js`, `seller-payment-account.model.js`, `seller-payment-account.repository.js`, `seller-payment-account.routes.js`, `seller-payment-account.schema.js`, `seller-payment-account.service.js`, and `seller-payment-account.test.js` in `src/modules/seller-payment-account/`.
- New seller settlement files: `index.js`, `seller-obligation.model.js`, `seller-reconciliation.repository.js`, `seller-reconciliation.service.js`, `seller-settlement-allocation.model.js`, `seller-settlement.controller.js`, `seller-settlement.model.js`, `seller-settlement.repository.js`, `seller-settlement.routes.js`, `seller-settlement.service.js`, `seller-settlement.test.js`, `seller-settlement.worker.js`, `seller-split.model.js`, `seller-split.repository.js`, `seller-split.service.js`, and `seller-split.test.js` in `src/modules/seller-settlement/`.
- Shared paise allocation: `src/shared/utils/allocate-paise.js`.

## Verification

The Node test suite reported 316 passing tests and one skipped replica-set suite. The replica-set suite requires `ORDER_TEST_MONGODB_URI` and contains the concurrent delivery archive and archived-order refund checks. The Windows sandbox blocked Node's subprocess-based test isolation, so the full suite ran with `--experimental-test-isolation=none`. Syntax checks passed for the application and the affected JavaScript modules. The repository has no lint or build script. Payment provider tests used mocks. No live registrations, charges, transfers, or refunds were issued.
