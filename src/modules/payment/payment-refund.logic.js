import { HttpError } from "../../shared/http/http-error.js";

function fractionOf(total, selected, quantity) {
  return Number(BigInt(total) * BigInt(selected) / BigInt(quantity));
}

export function calculateRefund(snapshot, input, previousRefunds, order) {
  const priorQuantity = new Map();
  let reserved = 0;
  let deliveryRefunded = 0;
  for (const refund of previousRefunds) {
    reserved += refund.amount_paise;
    deliveryRefunded += refund.delivery_fee_refund_paise ?? 0;
    for (const item of refund.items) {
      const key = String(item.item_id);
      priorQuantity.set(key, (priorQuantity.get(key) ?? 0) + item.quantity);
    }
  }
  const scope = input.scope ?? "items";
  const entireOrder = scope === "entire_order_cancelled" || scope === "delivery_failed";
  const delivered = order?.status === "delivered" || Boolean(order?.delivery?.delivered_at && order?.delivery?.customer_otp?.verified_at);
  if (entireOrder && delivered) throw new HttpError(409, "Delivery has already completed. Use exceptional refund approval if applicable");
  const remainingDeliveryFee = Math.max(0, (snapshot.captured_delivery_fee_paise ?? 0) - deliveryRefunded);
  const deliveryFee = entireOrder ? remainingDeliveryFee : (input.delivery_fee_refund_paise ?? 0);
  if (deliveryFee > remainingDeliveryFee) throw new HttpError(409, "Delivery fee refund exceeds the remaining captured delivery fee");
  if (!entireOrder && deliveryFee > 0 && (!delivered || !input.delivery_fee_exception_reason?.trim())) {
    throw new HttpError(409, "Delivery fee refund requires exceptional approval for a completed delivery");
  }
  const items = new Map();
  for (const seller of snapshot.sellers) {
    for (const shop of seller.shops) {
      for (const item of shop.items ?? []) {
        items.set(String(item.item_id), { item, shop_order_id: shop.shop_order_id, seller_id: seller.seller_id });
      }
    }
  }
  const seen = new Set();
  const selected = entireOrder ? [...items.values()].flatMap(({ item, shop_order_id }) => {
    const itemId = String(item.item_id);
    const quantity = item.quantity - (priorQuantity.get(itemId) ?? 0);
    return quantity > 0 ? [{ item_id: itemId, shop_order_id: String(shop_order_id), quantity }] : [];
  }) : input.items;
  const adjustments = selected.map((selection) => {
    const entry = items.get(selection.item_id);
    if (!entry || String(entry.shop_order_id) !== selection.shop_order_id || seen.has(selection.item_id)) {
      throw new HttpError(400, "Refund contains an invalid or duplicate shop item");
    }
    seen.add(selection.item_id);
    const { item, ...identity } = entry;
    const before = priorQuantity.get(selection.item_id) ?? 0;
    const after = before + selection.quantity;
    if (after > item.quantity) throw new HttpError(409, "Refund quantity exceeds the remaining refundable quantity");
    const delta = (value) => fractionOf(value, after, item.quantity) - fractionOf(value, before, item.quantity);
    const sellerCustomer = delta(item.seller_customer_paise);
    const platformReversal = delta(item.seller_earning_paise - item.seller_customer_paise);
    return {
      ...identity,
      item_id: item.item_id,
      quantity: selection.quantity,
      customer_refund_paise: sellerCustomer + delta(item.customer_refundable_paise - item.seller_customer_paise),
      seller_reversal_paise: sellerCustomer + platformReversal,
      platform_reversal_paise: platformReversal,
    };
  });
  const goodwill = input.goodwill_paise ?? 0;
  const amount = adjustments.reduce((sum, item) => sum + item.customer_refund_paise, goodwill + deliveryFee);
  const remainingItemPayment = snapshot.payable_paise - (snapshot.captured_delivery_fee_paise ?? 0) - (reserved - deliveryRefunded);
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > snapshot.payable_paise - reserved || amount - deliveryFee > remainingItemPayment) {
    throw new HttpError(409, "Refund amount exceeds the captured amount available for refund or is zero");
  }
  return {
    items: adjustments, amount_paise: amount, goodwill_paise: goodwill, scope, delivery_fee_refund_paise: deliveryFee,
    ...(!entireOrder && deliveryFee ? { delivery_fee_exception_reason: input.delivery_fee_exception_reason.trim() } : {}),
  };
}
