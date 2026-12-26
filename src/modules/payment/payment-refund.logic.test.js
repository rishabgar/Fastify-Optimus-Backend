import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import fastifyJwt from "@fastify/jwt";
import paymentRoutes from "./payment.routes.js";
import { calculateRefund } from "./payment-refund.logic.js";
import { createSellerFundingSnapshot } from "./seller-funding.js";
import { createPaymentRefundService } from "./payment-refund.service.js";

function fixture() {
  return createSellerFundingSnapshot({
    pricing: { payable_amount: 9, delivery_fee: 0, platform_coupon_cost: 1 },
    shop_orders: [
      { status: "out_for_delivery", _id: "shopA", seller_id: "sellerA", seller_earning: 6, commission_amount: 0,
        items: [{ _id: "itemA", quantity: 2, line_total: 6 }] },
      { status: "out_for_delivery", _id: "shopB", seller_id: "sellerB", seller_earning: 4, commission_amount: 0,
        items: [{ _id: "itemB", quantity: 1, line_total: 4 }] },
    ],
  });
}

test("refund reverses only selected seller's entitlement and its platform subsidy", () => {
  const snapshot = fixture();
  const input = { items: [{ item_id: "itemA", shop_order_id: "shopA", quantity: 1 }] };
  const result = calculateRefund(snapshot, input, []);
  assert.deepEqual(result, { amount_paise: 270, goodwill_paise: 0, scope: "items", delivery_fee_refund_paise: 0, items: [{
    item_id: "itemA", shop_order_id: "shopA", seller_id: "sellerA", quantity: 1,
    customer_refund_paise: 270, seller_reversal_paise: 300, platform_reversal_paise: 30,
  }] });
  assert.deepEqual(calculateRefund(snapshot, input, [result]), result);
  assert.throws(() => calculateRefund(snapshot, input, [result, result]), { statusCode: 409 });
  assert.throws(() => calculateRefund(snapshot, { ...input, goodwill_paise: 631 }, []), { statusCode: 409 });
  assert.throws(() => calculateRefund(snapshot, { items: [{ ...input.items[0], shop_order_id: "shopB" }] }, []), { statusCode: 400 });
});

test("entire pre-delivery cancellation or failed delivery refunds the captured fee once", () => {
  const snapshot = { ...fixture(), payable_paise: 1050, captured_delivery_fee_paise: 150 };
  for (const scope of ["entire_order_cancelled", "delivery_failed"]) {
    const result = calculateRefund(snapshot, { scope }, [], { status: "out_for_delivery" });
    assert.equal(result.amount_paise, 1050);
    assert.equal(result.delivery_fee_refund_paise, 150);
    assert.throws(() => calculateRefund(snapshot, { scope }, [result], { status: "out_for_delivery" }), { statusCode: 409 });
    assert.throws(() => calculateRefund(snapshot, { scope }, [], { status: "delivered" }), { statusCode: 409 });
  }
});

test("successful delivery retains the fee for partial shop refunds and supports an explicitly approved fee exception", () => {
  const snapshot = { ...fixture(), payable_paise: 1050, captured_delivery_fee_paise: 150 };
  const delivered = { status: "delivered", delivery: { delivered_at: new Date(), customer_otp: { verified_at: new Date() } } };
  const merchandise = calculateRefund(snapshot, { items: [{ shop_order_id: "shopA", item_id: "itemA", quantity: 2 }] }, [], delivered);
  assert.equal(merchandise.delivery_fee_refund_paise, 0);
  const input = { items: [], delivery_fee_refund_paise: 100 };
  assert.throws(() => calculateRefund(snapshot, input, [], delivered), { statusCode: 409 });
  const approved = calculateRefund(snapshot, { ...input, delivery_fee_exception_reason: "Customer support approved" }, [merchandise], delivered);
  assert.equal(approved.amount_paise, 100);
  assert.equal(approved.delivery_fee_refund_paise, 100);
  assert.deepEqual(approved.items, []);
  assert.throws(() => calculateRefund(snapshot, { ...input, delivery_fee_exception_reason: "Customer support approved" }, [approved], delivered), { statusCode: 409 });
});

test("a regular admin cannot issue or inspect refunds without explicit refund permission", async () => {
  const service = createPaymentRefundService({ client: { environment: "development" }, allowedAdmins: [] });
  await assert.rejects(service.createAdminRefund("regular-admin", "order", {}, "key"), { statusCode: 403 });
  await assert.rejects(service.getAdminRefund("regular-admin", "order", "refund"), { statusCode: 403 });
});

test("only an admin can pass a whole-order request and the schema excludes a caller-chosen fee", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  await app.register(fastifyJwt, { secret: "only-for-this-test" });
  await app.register(paymentRoutes, { service: {
    createAdminRefund: async (_admin, _order, body) => body,
    getAdminRefund: async () => ({}),
  } });
  const url = "/admin/orders/507f1f77bcf86cd799439011/refunds";
  const request = (role, payload) => app.inject({ method: "POST", url, payload, headers: {
    authorization: `Bearer ${app.jwt.sign({ user_id: "admin", role })}`,
    "idempotency-key": "96ef2015-4c31-437d-a4fe-455df3ac5678",
  } });
  const body = { scope: "delivery_failed", reason: "Delivery partner confirmed failed shipment" };
  assert.equal((await request("customer", body)).statusCode, 403);
  assert.equal((await request("admin", { ...body, delivery_fee_refund_paise: 1 })).statusCode, 400);
  const response = await request("admin", body);
  assert.equal(response.statusCode, 200, response.body);
});

test("full merchandise refund uses the captured price and keeps the order earnings snapshots", () => {
  const snapshot = fixture();
  const result = calculateRefund(snapshot, { items: [
    { item_id: "itemA", shop_order_id: "shopA", quantity: 2 },
    { item_id: "itemB", shop_order_id: "shopB", quantity: 1 },
  ] }, []);
  assert.equal(result.amount_paise, 900);
  assert.equal(result.items.reduce((sum, item) => sum + item.platform_reversal_paise, 0), 100);
  assert.equal(snapshot.sellers[0].earning_paise, 600);
});
