import assert from "node:assert/strict";
import test from "node:test";
import { createSellerFundingSnapshot } from "./seller-funding.js";

test("funding snapshot groups shops by seller and preserves the coupon shortfall in the quote", () => {
  const shop = (_id, seller_id, seller_earning, status = "out_for_delivery") => ({ _id, seller_id, seller_earning, status, commission_amount: 0 });
  const order = {
    shop_orders: [shop("A", "one", 500), shop("B", "one", 300), shop("C", "two", 200), shop("D", "other", 400, "rejected")],
    pricing: { payable_amount: 900, delivery_fee: 50, platform_coupon_cost: 100, price_protection_discount: 50 },
  };
  const snapshot = createSellerFundingSnapshot(order);
  assert.deepEqual(snapshot.sellers.map((seller) => [seller.seller_id, seller.earning_paise, seller.shops.length]), [
    ["one", 80000, 2], ["two", 20000, 1],
  ]);
  assert.equal(snapshot.payable_paise, 90000);
  assert.equal(snapshot.platform_coupon_paise, 10000);
  assert.equal(snapshot.price_protection_paise, 5000);
  assert.equal(snapshot.delivery_fee_paise, 5000);
  assert.equal(snapshot.captured_delivery_fee_paise, 5000);
  assert.deepEqual(snapshot.sellers.map(({ customer_funded_paise, platform_funded_paise }) => [customer_funded_paise, platform_funded_paise]), [
    [68000, 12000], [17000, 3000],
  ]);
  assert.deepEqual(snapshot.sellers[0].shops.map(({ customer_funded_paise }) => customer_funded_paise), [42500, 25500]);
});
