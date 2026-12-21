import assert from "node:assert/strict";
import test from "node:test";
import { Types } from "mongoose";
import { orderModel } from "./order.model.js";

test("order model makes customer idempotency keys unique", () => {
  const index = orderModel.schema.indexes().find(
    ([fields]) => fields.customer_id === 1 && fields.idempotency_key === 1,
  );

  assert.ok(index);
  assert.equal(index[1].unique, true);
  assert.equal(index[1].partialFilterExpression.idempotency_key.$type, "string");
});

test("initial orders validate and delivery requires both payment and verified OTP", async () => {
  const location = { type: "Point", coordinates: [77, 28] };
  const order = new orderModel({
    order_number: "TEST-1",
    customer_id: new Types.ObjectId(),
    delivery_address: { recipient_name: "Customer", phone: "9999999999", address: "Address", location },
    shop_orders: [{
      shop_id: new Types.ObjectId(), seller_id: new Types.ObjectId(),
      shop_snapshot: { shop_name: "Shop", shop_address: "Address", location },
      items: [{
        seller_product_id: new Types.ObjectId(), variant_id: new Types.ObjectId(),
        product_type: "individual", product_name: "Rice", variant_label: "1 kg",
        unit_price: 100, quantity: 1, line_total: 100,
      }],
      items_total: 100, commission_pct: 10, commission_amount: 10, seller_earning: 90,
    }],
    pricing: { items_total_original: 100, items_total: 100, payable_amount: 100 },
    payment_method: "cod",
  });
  await order.validate();
  order.status = "delivered";
  await assert.rejects(order.validate(), (error) => Boolean(error.errors?.payment_status && error.errors?.["delivery.customer_otp"]));
  order.payment_status = "paid";
  order.delivery.customer_otp = { verified_at: new Date() };
  await order.validate();
});
