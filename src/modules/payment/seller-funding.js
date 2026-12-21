import { HttpError } from "../../shared/http/http-error.js";
import { allocatePaise } from "../../shared/utils/allocate-paise.js";

function toPaise(value) {
  const paise = Math.round(value * 100);
  if (typeof value !== "number" || !Number.isSafeInteger(paise) || paise < 0 || paise / 100 !== value) {
    throw new HttpError(409, "Order pricing must be reviewed before payment");
  }
  return paise;
}

export function createSellerFundingSnapshot(order) {
  const sellers = new Map();
  for (const shop of order.shop_orders.filter((entry) => entry.status === "out_for_delivery")) {
    const sellerId = String(shop.seller_id);
    const group = sellers.get(sellerId) ?? { seller_id: shop.seller_id, earning_paise: 0, shops: [] };
    const earning = toPaise(shop.seller_earning);
    group.shops.push({
      shop_order_id: shop._id, earning_paise: earning, commission_paise: toPaise(shop.commission_amount),
      items: (shop.items ?? []).map((item) => ({ item_id: item._id, quantity: item.quantity, line_paise: toPaise(item.line_total) })),
    });
    group.earning_paise += earning;
    if (!Number.isSafeInteger(group.earning_paise)) throw new HttpError(409, "Order pricing must be reviewed before payment");
    sellers.set(sellerId, group);
  }
  if (!sellers.size) throw new HttpError(409, "Order has no payable shop orders");
  const groups = [...sellers.values()];
  const payable = toPaise(order.pricing.payable_amount);
  const deliveryFee = toPaise(order.pricing.delivery_fee);
  const capturedDeliveryFee = Math.min(deliveryFee, payable);
  const itemBudget = payable - capturedDeliveryFee;
  const customerFunds = allocatePaise(groups.map((group) => group.earning_paise), itemBudget);
  const shops = groups.flatMap((group) => group.shops);
  const merchantFunds = allocatePaise(shops.map((shop) => shop.commission_paise), itemBudget - customerFunds.reduce((sum, amount) => sum + amount, 0));
  const customerCommission = new Map(shops.map((shop, index) => [String(shop.shop_order_id), merchantFunds[index]]));
  return {
    payable_paise: payable,
    delivery_fee_paise: deliveryFee,
    platform_coupon_paise: toPaise(order.pricing.platform_coupon_cost ?? order.pricing.coupon_discount ?? 0),
    price_protection_paise: toPaise(order.pricing.price_protection_discount ?? 0),
    captured_delivery_fee_paise: capturedDeliveryFee,
    sellers: groups.map((seller, index) => {
      const customerFunded = customerFunds[index];
      const shopFunds = allocatePaise(seller.shops.map((shop) => shop.earning_paise), customerFunded);
      return {
        ...seller,
        customer_funded_paise: customerFunded,
        platform_funded_paise: seller.earning_paise - customerFunded,
        shops: seller.shops.map((shop, shopIndex) => {
          const customerShare = shopFunds[shopIndex];
          const sellerItemShares = allocatePaise(shop.items.map((item) => item.line_paise), shop.earning_paise);
          const sellerCustomer = allocatePaise(sellerItemShares, customerShare);
          const commissionShares = allocatePaise(shop.items.map((item, itemIndex) => item.line_paise - sellerItemShares[itemIndex]), customerCommission.get(String(shop.shop_order_id)));
          return {
            ...shop,
            customer_funded_paise: customerShare,
            platform_funded_paise: shop.earning_paise - customerShare,
            items: shop.items.map((item, itemIndex) => ({
              ...item,
              seller_earning_paise: sellerItemShares[itemIndex],
              seller_customer_paise: sellerCustomer[itemIndex],
              customer_refundable_paise: sellerCustomer[itemIndex] + commissionShares[itemIndex],
            })),
          };
        }),
      };
    }),
  };
}
