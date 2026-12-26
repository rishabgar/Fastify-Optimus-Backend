import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createCashfreeClient } from "../payment/cashfree.client.js";
import { createOnlinePaymentService } from "../payment/online-payment.service.js";
import { paymentRepository } from "../payment/payment.repository.js";
import { createSellerSettlementService, deliveredSellerObligations } from "./seller-settlement.service.js";

test("delivered obligations cover COD and zero-payable without including rejected shops or delivery earnings", () => {
  const order = {
    _id: "order", payment_method: "cod", payment_status: "paid",
    delivery: { delivered_at: new Date(), earning_amount: 80 },
    shop_orders: [
      { _id: "A", status: "delivered", seller_id: "one", seller_earning: 42.25 },
      { _id: "B", status: "rejected", seller_id: "two", seller_earning: 300 },
    ],
  };
  for (const [method, status, source, fundingStatus] of [
    ["cod", "paid", "cod", "pending_funding"],
    ["online", "not_required", "zero_payable", "pending_funding"],
    ["online", "paid", "online", "pending_allocation"],
  ]) {
    const rows = deliveredSellerObligations({ ...order, payment_method: method, payment_status: status });
    assert.deepEqual(rows, [{
      order_id: "order", shop_order_id: "A", seller_id: "one", amount_paise: 4225,
      ...(source === "zero_payable" ? { customer_funded_paise: 0, platform_funded_paise: 4225 } : {}),
      source, funding_status: fundingStatus, delivered_at: order.delivery.delivered_at,
    }]);
  }
});

test("settlement webhook verifies the raw body and records only allowed provider fields", async () => {
  const secret = "test-webhook-secret";
  const timestamp = "1700000000000";
  let saved;
  const settlementService = createSellerSettlementService({
    environment: "development",
    findByVendor: async () => ({ seller_id: "seller" }),
    repository: { storeSettlement: async (record) => { saved = record; return true; } },
  });
  const client = createCashfreeClient({ env: { CASHFREE_DEVELOPMENT_WEBHOOK_SECRET: secret }, environment: "development" });
  const service = createOnlinePaymentService(client, settlementService.applyProviderEvent);
  const eventAt = "2026-12-20T08:00:00+05:30";
  for (const [type, status] of [["CREATED", "CREATED"], ["SUCCESS", "SUCCESS"], ["FAILED", "FAILED"], ["REVERSED", "REVERSED"]]) {
    const payload = Buffer.from(JSON.stringify({
      type: `VENDOR_SETTLEMENT_${type}`, event_time: eventAt,
      data: { settlement: { status, settlement_id: 123, vendor_id: "vendor", settled_on: eventAt, amount_settled: 41.65,
        vendor_transaction_amount: 42.25, service_charge: 0.5, service_tax: 0.1, account_number: "sensitive", utr: "123456789" } },
    }));
    const signature = createHmac("sha256", secret).update(timestamp).update(payload).digest("base64");
    await assert.rejects(service.webhook(payload, { "x-webhook-signature": "invalid", "x-webhook-timestamp": timestamp }), { statusCode: 401 });
    assert.deepEqual(await service.webhook(payload, { "x-webhook-signature": signature, "x-webhook-timestamp": timestamp }), { ignored: false });
    assert.equal(saved.status, status === "CREATED" ? "INITIATED" : status);
    assert.equal(saved.net_paise, status === "SUCCESS" ? 4165 : undefined);
    assert.equal(saved.gross_paise, 4225);
    assert.equal(saved.utr, "123456789");
    assert.equal(saved.account_number, undefined);
  }
});

test("a failed provider transaction is idempotent and leaves its checkout open", async (t) => {
  const events = new Map();
  const attempt = { _id: "local-payment", method: "online", status: "created", amount: 15, currency: "INR", gateway: { environment: "development" } };
  t.mock.method(paymentRepository, "findEvent", async (key) => events.get(key));
  t.mock.method(paymentRepository, "merchantTarget", async () => ({ orderId: "local-order", attemptId: attempt._id }));
  t.mock.method(paymentRepository, "getAttempt", async () => attempt);
  t.mock.method(paymentRepository, "recordEvent", async (event) => events.set(event._id, event));
  const service = createOnlinePaymentService({ environment: "development", verifySignature: () => true });
  const payload = Buffer.from(JSON.stringify({ type: "PAYMENT_FAILED_WEBHOOK", data: {
    order: { order_id: "ok123", order_amount: 15, order_currency: "INR" },
    payment: { cf_payment_id: "102030", payment_status: "FAILED" },
  } }));
  assert.deepEqual(await service.webhook(payload, {}), { ignored: false });
  assert.deepEqual(await service.webhook(payload, {}), { ignored: true });
  assert.equal(events.get("development:failed:102030").outcome, "failed_attempt");
  assert.equal(attempt.status, "created");
});
