import assert from "node:assert/strict";
import test from "node:test";
import { createSellerSplitService } from "./seller-split.service.js";

test("split submission uses the customer-funded paise once, after the provider delay", async () => {
  let job;
  let submitted;
  const service = createSellerSplitService({
    client: {
      environment: "development", getOrderSplits: async () => null,
      getOrderRefunds: async () => [], getOrderDisputes: async () => [],
      splitAfterPayment: async (id, splits, key) => {
        submitted = { id, splits, key };
        return { status: "OK" };
      },
    },
    activeVendorForSeller: async (sellerId) => `vendor_${sellerId}`,
    windowMinutes: 24 * 60,
    repository: {
      create: async (fields) => { job = fields; },
      claim: async () => job.status ? null : { ...job, attempt_count: 1 },
      pinShares: async () => true,
      finish: async (_job, fields) => Object.assign(job, fields),
    },
  });
  const paid = new Date(Date.now() - 130_000);
  await service.queue({ _id: "order", delivery: { delivered_at: new Date(paid.getTime() + 1000) } }, {
    _id: "payment", status: "paid", paid_via: "cashfree", paid_at: paid,
    gateway: { environment: "development", merchant_order_id: "ok123", gateway_payment_id: "456", captured_at: paid },
    seller_funding: { sellers: [{ seller_id: "one", customer_funded_paise: 72000, platform_funded_paise: 8000 },
      { seller_id: "two", customer_funded_paise: 18000, platform_funded_paise: 2000 }] },
  });
  assert.equal(job.next_attempt_at.getTime(), paid.getTime() + 120_000);
  assert.equal(await service.runNext((error) => assert.fail(error)), true);
  assert.deepEqual(submitted, { id: "ok123", key: job.idempotency_key, splits: [
    { vendor_id: "vendor_one", amount: 720 }, { vendor_id: "vendor_two", amount: 180 },
  ] });
  assert.equal(job.status, "submitted");
  assert.equal(await service.runNext(() => {}), false);
});

test("a dispute holds a split for review before any funds are released", async () => {
  const job = {
    _id: "payment", merchant_order_id: "ok234", expires_at: new Date(Date.now() + 60_000),
    shares: [{ cashfree_vendor_id: "vendor_one", amount_paise: 100 }],
  };
  let result;
  const service = createSellerSplitService({
    client: {
      environment: "development", getOrderSplits: async () => null,
      getOrderRefunds: async () => [], getOrderDisputes: async () => [{ dispute_status: "CHARGEBACK_CREATED" }],
      splitAfterPayment: () => assert.fail("funds must remain held"),
    },
    repository: { claim: async () => job, finish: async (_job, fields) => { result = fields; } },
  });
  await service.runNext((error) => assert.fail(error));
  assert.deepEqual(result, { status: "requires_review", review_reason: "refund_or_dispute_requires_review" });
});
