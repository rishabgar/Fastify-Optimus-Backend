import assert from "node:assert/strict";
import test from "node:test";
import { kolkataIncomePeriodStarts, onlinePayable, readPlatformCommission, remainingOrderPricing, shopOrderEarnings } from "./order.logic.js";

test("commission accepts zero and calculates the subtotal and earnings in paise", () => {
  const items = [{ line_total: 0.29 }, { line_total: 0.31 }];
  assert.deepEqual(shopOrderEarnings(items, readPlatformCommission("0")), {
    items_total: 0.6, commission_pct: 0, commission_amount: 0, seller_earning: 0.6,
  });
  assert.deepEqual(shopOrderEarnings(items, readPlatformCommission("12.5")), {
    items_total: 0.6, commission_pct: 12.5, commission_amount: 0.08, seller_earning: 0.52,
  });
  assert.equal(shopOrderEarnings([{ line_total: 12.5 }], readPlatformCommission("2.28")).commission_amount, 0.29);
  for (const value of ["", "abc", "NaN", "Infinity", "-1", "100.01", "0x10"]) {
    assert.throws(() => readPlatformCommission(value), /PLATFORM_COMMISSION_PCT/);
  }
});

test("seller income uses Kolkata midnight and Monday for each calendar period", () => {
  const midnight = new Date("2026-12-31T18:30:00.000Z");
  const weekStart = new Date("2026-12-27T18:30:00.000Z");
  assert.deepEqual(kolkataIncomePeriodStarts(new Date(midnight.getTime() - 1)), {
    today: new Date("2026-12-30T18:30:00.000Z"),
    month: new Date("2026-11-30T18:30:00.000Z"),
    week: weekStart,
    year: new Date("2025-12-31T18:30:00.000Z"),
  });
  assert.deepEqual(kolkataIncomePeriodStarts(midnight), {
    today: midnight,
    month: midnight,
    week: weekStart,
    year: midnight,
  });
  const nextMonday = new Date("2027-01-03T18:30:00.000Z");
  assert.equal(kolkataIncomePeriodStarts(nextMonday).week.getTime(), nextMonday.getTime());
});

test("partial rejection charges only the remaining shops and reapplies the coupon cap", () => {
  const order = {
    shop_orders: [{ status: "accepted", items_total: 600 }, { status: "rejected", items_total: 400 }],
    pricing: { delivery_fee: 20, payable_amount: 970 },
  };
  assert.deepEqual(remainingOrderPricing(order), {
    items_total: 600, delivery_fee: 20, coupon_discount: 0, platform_coupon_cost: 0,
    price_protection_discount: undefined, payable_amount: 620,
  });
  const percentage = { type: "percentage", value: 10, max_discount: 50, min_order_value: 500 };
  const priced = remainingOrderPricing(order, percentage);
  assert.equal(priced.coupon_discount, 50);
  assert.equal(priced.payable_amount, 570);
});

test("a sub-rupee online balance is covered by the platform and a cash balance is preserved", () => {
  assert.equal(onlinePayable("online", 0.99), 0);
  assert.equal(onlinePayable("online", 1), 1);
  assert.equal(onlinePayable("cod", 0.99), 0.99);
});

test("the final payable amount does not depend on the order of shop rejections", () => {
  const coupon = { type: "fixed", value: 800, min_order_value: 800 };
  for (const sequence of [[200, 300], [300, 200]]) {
    const order = {
      shop_orders: [500, 300, 200].map((items_total) => ({ status: "accepted", items_total })),
      pricing: { delivery_fee: 0, payable_at_placement: 200, payable_amount: 200 },
    };
    for (const amount of sequence) {
      order.shop_orders.find((shop) => shop.items_total === amount).status = "rejected";
      Object.assign(order.pricing, remainingOrderPricing(order, coupon));
    }
    assert.equal(order.pricing.items_total, 500);
    assert.equal(order.pricing.payable_amount, 200);
    assert.equal(order.pricing.price_protection_discount, 300);
  }
});
