import { randomInt } from "node:crypto";
import { CASHFREE_MIN_AMOUNT } from "../payment/payment.constants.js";

const otpLifetimeMs = 30 * 60 * 1000;
export const otpAttemptLimit = 5;
export const activeShopOrderStatuses = ["processing", "accepted", "packed", "out_for_delivery"];
export const sellerOrderStatusFilters = {
  active: activeShopOrderStatuses,
  delivered: ["delivered"],
  rejected_cancelled: ["rejected", "cancelled"],
};

export function activeShopOrders(order) {
  return order.shop_orders.filter((shop) => !["rejected", "cancelled"].includes(shop.status));
}

export function deriveParentStatus(order) {
  const active = activeShopOrders(order);
  if (!active.length) return "cancelled";
  if (active.every((shop) => shop.status === "delivered")) return "delivered";
  if (active.every((shop) => ["out_for_delivery", "delivered"].includes(shop.status))) return "out_for_delivery";
  if (active.every((shop) => ["packed", "out_for_delivery", "delivered"].includes(shop.status))) return "packed";
  if (active.every((shop) => ["accepted", "packed", "out_for_delivery", "delivered"].includes(shop.status))) return "accepted";
  return "processing";
}

export function otp() {
  return { code: String(randomInt(100000, 1000000)), generated_at: new Date(), attempts: 0 };
}

export function otpExpiresAt(challenge) {
  return new Date(challenge?.generated_at?.getTime() + otpLifetimeMs);
}

export function isOtpCurrent(challenge) {
  return Boolean(challenge?.code) && otpExpiresAt(challenge).getTime() > Date.now();
}

export function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function readPlatformCommission(value = process.env.PLATFORM_COMMISSION_PCT) {
  if (value === undefined) return 0;
  const percentage = Number(value);
  if (!/^\d+(?:\.\d+)?$/.test(value.trim()) || !Number.isFinite(percentage) || percentage > 100) {
    throw new Error("PLATFORM_COMMISSION_PCT must be a finite percentage between 0 and 100");
  }
  return percentage;
}

export function shopOrderEarnings(items, commissionPct) {
  const itemsPaise = items.reduce((sum, item) => sum + Math.round(item.line_total * 100), 0);
  const [decimal, exponent = "0"] = String(commissionPct).split("e");
  const [whole, fraction = ""] = decimal.split(".");
  const divisor = 10n ** BigInt(fraction.length + 2 - Number(exponent));
  const scaledCommission = BigInt(itemsPaise) * BigInt(whole + fraction);
  const commissionPaise = Number((scaledCommission + divisor / 2n) / divisor);
  return {
    items_total: itemsPaise / 100,
    commission_pct: commissionPct,
    commission_amount: commissionPaise / 100,
    seller_earning: (itemsPaise - commissionPaise) / 100,
  };
}

export function couponDiscount(coupon, subtotal) {
  if (!coupon?.type || subtotal < (coupon.min_order_value ?? 0)) return 0;
  const discount = coupon.type === "percentage"
    ? Math.min(subtotal * coupon.value / 100, coupon.max_discount ?? Infinity)
    : coupon.value;
  return roundMoney(Math.min(subtotal, discount));
}

export function remainingOrderPricing(order, coupon) {
  const shops = activeShopOrders(order);
  const itemsTotal = roundMoney(shops.reduce((sum, shop) => sum + shop.items_total, 0));
  const fee = shops.length ? order.pricing.delivery_fee : 0;
  const discount = couponDiscount(coupon, itemsTotal);
  const total = roundMoney(itemsTotal + fee - discount);
  const originalQuote = order.pricing.payable_at_placement ?? order.pricing.payable_amount;
  const payable = onlinePayable(order.payment_method, Math.min(total, originalQuote));
  const protection = roundMoney(total - payable);
  return {
    items_total: itemsTotal,
    delivery_fee: fee,
    coupon_discount: discount,
    platform_coupon_cost: discount,
    price_protection_discount: protection || undefined,
    payable_amount: payable,
  };
}

export function onlinePayable(method, amount) {
  return method === "online" && amount < CASHFREE_MIN_AMOUNT ? 0 : amount;
}

export function orderNumber() {
  return `OK${Date.now()}${Math.floor(Math.random() * 10000)}`;
}

export function kolkataIncomePeriodStarts(now) {
  const dayMs = 24 * 60 * 60 * 1000;
  const offsetMs = (5 * 60 + 30) * 60 * 1000;
  const localDate = new Date(now.getTime() + offsetMs);
  const year = localDate.getUTCFullYear();
  const month = localDate.getUTCMonth();
  const today = localDate.setUTCHours(0, 0, 0, 0);
  const daysSinceMonday = (localDate.getUTCDay() + 6) % 7;

  return {
    today: new Date(today - offsetMs),
    month: new Date(Date.UTC(year, month, 1) - offsetMs),
    week: new Date(today - daysSinceMonday * dayMs - offsetMs),
    year: new Date(Date.UTC(year, 0, 1) - offsetMs),
  };
}
