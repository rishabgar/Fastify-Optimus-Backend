import { Types } from "mongoose";
import { HttpError } from "../../shared/http/http-error.js";
import { assertIdempotentReplay, requestFingerprint } from "../../shared/http/idempotency.js";
import { runInTransaction } from "../../shared/database/transaction.js";
import cartModel from "../cart/cart.model.js";
import couponModel from "../coupon/coupon.model.js";
import userCouponModel from "../coupon/user-coupon.model.js";
import { consumeInventory, releaseInventory, reserveInventory } from "../inventory/inventory.service.js";
import { consumeInventory, releaseInventory, reserveInventory } from "../inventory/inventory.service.js";
import productModel from "../product/product.model.js";
import sellerProductModel from "../seller-product/seller-product.model.js";
import shopModel from "../shop/shop.model.js";
import { userModel } from "../user/user.model.js";
import { createRewardService } from "../reward/reward.service.js";
import {
  activeShopOrders, couponDiscount, deriveParentStatus, isOtpCurrent, kolkataDayRange, onlinePayable, orderNumber,
  otp, otpAttemptLimit, otpExpiresAt, readPlatformCommission, remainingOrderPricing, roundMoney as r2, shopOrderEarnings,
} from "./order.logic.js";
import {
  activeShopOrders, couponDiscount, deriveParentStatus, isOtpCurrent, kolkataDayRange, onlinePayable, orderNumber,
  otp, otpAttemptLimit, otpExpiresAt, readPlatformCommission, remainingOrderPricing, roundMoney as r2, shopOrderEarnings,
} from "./order.logic.js";
import orderHistoryModel from "./order-history.model.js";
import orderModel, { validDeliveryCoordinates } from "./order.model.js";
import deliveryEarningModel from "./delivery-earning.model.js";

const terminalShopStatuses = new Set(["rejected", "cancelled", "delivered"]);
const deliveryFee = () => Math.max(Number(process.env.DELIVERY_FEE) || 0, 0);

function fail(statusCode, message) { throw new HttpError(statusCode, message); }
function ensureId(value, label) { if (!Types.ObjectId.isValid(value)) fail(400, `Invalid ${label}`); }
function pagination(query = {}) {
  const page = query.page ?? 1;
  const limit = query.limit ?? 20;
  return { page, limit, skip: (page - 1) * limit };
}
function pageData(items, total, { page, limit }) {
  return { items, pagination: { page, limit, total, total_pages: Math.ceil(total / limit) } };
}

function itemResponse(item) {
  return {
    seller_product_id: item.seller_product_id,
    variant_id: item.variant_id,
    product_type: item.product_type,
    ...(item.product_id ? { product_id: item.product_id } : {}),
    ...(item.product_variant_id ? { product_variant_id: item.product_variant_id } : {}),
    ...(item.product_category_id ? { product_category_id: item.product_category_id } : {}),
    product_name: item.product_name,
    ...(item.brand_name ? { brand_name: item.brand_name } : {}),
    variant_label: item.variant_label,
    ...(item.quantity_value != null ? { quantity_value: item.quantity_value, quantity_unit: item.quantity_unit } : {}),
    ...(item.image_url ? { image_url: item.image_url } : {}),
    ...(item.seller_sku ? { seller_sku: item.seller_sku } : {}),
    unit_price: item.unit_price,
    ...(item.mrp != null ? { mrp: item.mrp } : {}),
    quantity: item.quantity,
    line_total: item.line_total,
  };
}

function shopOrderResponse(shop, { includeFinancials = false } = {}) {
  return {
    shop_order_id: shop._id,
    shop_id: shop.shop_id,
    status: shop.status,
    shop: shop.shop_snapshot,
    items: shop.items.map(itemResponse),
    items_total: shop.items_total,
    ...(includeFinancials ? {
      commission_pct: shop.commission_pct,
      commission_amount: shop.commission_amount,
      seller_earning: shop.seller_earning,
    } : {}),
    ...(shop.rejection_reason ? { rejection_reason: shop.rejection_reason } : {}),
    timeline: shop.timeline.map((entry) => ({ status: entry.status, at: entry.at, ...(entry.note ? { note: entry.note } : {}) })),
  };
}

function otpResponse(field, challenge) {
  if (!isOtpCurrent(challenge) || challenge.verified_at || challenge.attempts >= otpAttemptLimit) return {};
  return { [field]: { code: challenge.code, generated_at: challenge.generated_at, expires_at: otpExpiresAt(challenge) } };
}

function otpResponse(field, challenge) {
  if (!isOtpCurrent(challenge) || challenge.verified_at || challenge.attempts >= otpAttemptLimit) return {};
  return { [field]: { code: challenge.code, generated_at: challenge.generated_at, expires_at: otpExpiresAt(challenge) } };
}

function addressResponse(address) {
  return {
    recipient_name: address.recipient_name,
    phone: address.phone,
    address: address.address,
    location: address.location,
  };
}

function customerOrderResponse(order) {
  const { payable_at_placement, ...pricing } = order.pricing;
  const { payable_at_placement, ...pricing } = order.pricing;
  return {
    order_id: order._id,
    order_number: order.order_number,
    status: order.status,
    delivery_address: addressResponse(order.delivery_address),
    shop_orders: order.shop_orders.map((shop) => shopOrderResponse(shop)),
    pricing,
    pricing,
    ...(order.coupon?.coupon_id ? { coupon: { code: order.coupon.code, discount_at_placement: order.coupon.discount_at_placement } } : {}),
    payment_method: order.payment_method,
    payment_status: order.payment_status,
    ...(order.delivery?.partner_snapshot ? { delivery_partner: order.delivery.partner_snapshot } : {}),
    ...(order.status === "out_for_delivery" ? otpResponse("customer_otp", order.delivery?.customer_otp) : {}),
    ...(order.status === "out_for_delivery" ? otpResponse("customer_otp", order.delivery?.customer_otp) : {}),
  };
}

function sellerOrderResponse(order, sellerId) {
  return {
    order_id: order._id,
    order_number: order.order_number,
    status: order.status,
    customer: order.customer_snapshot,
    delivery_address: addressResponse(order.delivery_address),
    payment_status: order.payment_status,
    shop_orders: order.shop_orders
      .filter((shop) => String(shop.seller_id) === String(sellerId))
      .map((shop) => ({
        ...shopOrderResponse(shop, { includeFinancials: true }),
        ...(shop.status === "packed" ? otpResponse("pickup_otp", shop.pickup_otp) : {}),
      })),
      .map((shop) => ({
        ...shopOrderResponse(shop, { includeFinancials: true }),
        ...(shop.status === "packed" ? otpResponse("pickup_otp", shop.pickup_otp) : {}),
      })),
  };
}

function deliveryOrderResponse(order) {
  return {
    order_id: order._id,
    order_number: order.order_number,
    status: order.status,
    customer: order.customer_snapshot,
    delivery_address: addressResponse(order.delivery_address),
    shop_orders: order.shop_orders.map((shop) => shopOrderResponse(shop)),
    payment_method: order.payment_method,
    payment_status: order.payment_status,
    ...(order.delivery?.partner_id ? { payable_amount: order.pricing.payable_amount } : {}),
    ...(order.delivery?.partner_id ? { payable_amount: order.pricing.payable_amount } : {}),
    ...(order.delivery?.assigned_at ? { assigned_at: order.delivery.assigned_at } : {}),
    ...(order.delivery?.delivered_at ? { delivered_at: order.delivery.delivered_at } : {}),
    ...(order.delivery?.earning_amount != null ? { earning_amount: order.delivery.earning_amount } : {}),
  };
}

async function resolveAddress(customer, input, session) {
  let value;
  if (input.saved_address_id) {
    value = customer.saved_addresses.id(input.saved_address_id);
    if (!value) fail(404, "Saved address not found");
  } else value = input;
  const recipientName = input.recipient_name ?? value.recipient_name;
  const phone = input.phone ?? value.phone ?? customer.user_phone_no;
  if (!recipientName || !phone || !value.address || !Array.isArray(value.coordinates)) {
    fail(400, "Recipient name, phone, address, and coordinates are required");
  }
  if (!validDeliveryCoordinates(value.coordinates)) fail(400, "Coordinates must be [longitude, latitude] within valid ranges");
  if (!input.saved_address_id && input.save_address) {
    customer.saved_addresses.push({ recipient_name: recipientName, phone, address: value.address, coordinates: value.coordinates });
    await customer.save({ session });
  }
  return {
    ...(input.saved_address_id ? { saved_address_id: value._id } : {}),
    recipient_name: recipientName,
    phone,
    address: value.address,
    location: { type: "Point", coordinates: value.coordinates },
  };
}

async function resolveLine(line, session) {
  const sellerProduct = await sellerProductModel.findOne({ _id: line.seller_product_id, is_active: true, is_deleted: false }).session(session);
  if (!sellerProduct) fail(409, "A cart product is unavailable");
  const variant = sellerProduct.variants.id(line.variant_id) ?? sellerProduct.variants.find((row) => row.product_variant_id?.toString() === String(line.variant_id));
  if (!variant?.is_active || variant.available_quantity < line.quantity) fail(409, "A cart product variant is unavailable");
  const shop = await shopModel.findOne({ _id: sellerProduct.shop_id, is_active: true, is_deleted: false }).session(session).lean();
  if (!shop || shop.is_closed) fail(409, "A shop is unavailable");
  const master = sellerProduct.product_type === "common"
    ? await productModel.findOne({ _id: sellerProduct.product_id, is_active: true, is_deleted: false }).session(session).lean()
    : null;
  if (sellerProduct.product_type === "common" && !master) fail(409, "A cart product is unavailable");
  const masterVariant = master?.variants?.find((row) => String(row._id) === String(variant.product_variant_id));
  if (master && (!masterVariant || !masterVariant.is_active)) fail(409, "A cart product variant is unavailable");
  return {
    sellerProduct,
    shop,
    snapshot: {
      seller_product_id: sellerProduct._id,
      variant_id: variant._id,
      product_type: sellerProduct.product_type,
      ...(sellerProduct.product_id ? { product_id: sellerProduct.product_id } : {}),
      ...(variant.product_variant_id ? { product_variant_id: variant.product_variant_id } : {}),
      product_category_id: sellerProduct.product_type === "common" ? master.product_category_id : sellerProduct.product_category_id,
      product_name: sellerProduct.product_type === "common" ? (sellerProduct.product_name_override || master.product_name) : sellerProduct.product_name,
      ...(sellerProduct.product_type === "common" ? { brand_name: master.brand_name } : { brand_name: sellerProduct.brand_name }),
      variant_label: sellerProduct.product_type === "common" ? masterVariant.label : variant.label,
      ...(sellerProduct.product_type === "common" ? { quantity_value: masterVariant.quantity_value, quantity_unit: masterVariant.quantity_unit } : { quantity_value: variant.quantity_value, quantity_unit: variant.quantity_unit }),
      image_url: (sellerProduct.product_type === "common" ? sellerProduct.product_images_override?.[0]?.url || master.product_images?.[0]?.url : sellerProduct.product_images?.[0]?.url),
      seller_sku: variant.seller_sku,
      unit_price: variant.price,
      ...(variant.mrp != null ? { mrp: variant.mrp } : {}),
      quantity: line.quantity,
      line_total: r2(variant.price * line.quantity),
    },
  };
}

function buildShopOrders(lines, customerId, commissionPct) {
function buildShopOrders(lines, customerId, commissionPct) {
  const groups = new Map();
  for (const line of lines) {
    const key = String(line.shop._id);
    const group = groups.get(key) ?? { shop: line.shop, seller_id: line.sellerProduct.seller_id, items: [] };
    group.items.push(line.snapshot);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    return {
      shop_id: group.shop._id,
      seller_id: group.seller_id,
      status: "processing",
      shop_snapshot: { shop_name: group.shop.shop_name, shop_address: group.shop.shop_address, location: { type: "Point", coordinates: group.shop.seller_location.coordinates }, ...(group.shop.contact_phone ? { contact_phone: group.shop.contact_phone } : {}) },
      items: group.items,
      ...shopOrderEarnings(group.items, commissionPct),
      ...shopOrderEarnings(group.items, commissionPct),
      timeline: [{ status: "processing", by: customerId }],
    };
  });
}

async function reserveCoupon(customerId, couponId, subtotal, orderId, session) {
  if (!couponId) return { discount: 0 };
  const coupon = await couponModel.findOne({ _id: couponId, is_active: true, is_deleted: false }).session(session).lean();
  if (!coupon || (coupon.start_date && coupon.start_date > new Date()) || (coupon.end_date && coupon.end_date < new Date()) || subtotal < coupon.min_order_value) fail(409, "Coupon is not available");
async function reserveCoupon(customerId, couponId, subtotal, orderId, session) {
  if (!couponId) return { discount: 0 };
  const coupon = await couponModel.findOne({ _id: couponId, is_active: true, is_deleted: false }).session(session).lean();
  if (!coupon || (coupon.start_date && coupon.start_date > new Date()) || (coupon.end_date && coupon.end_date < new Date()) || subtotal < coupon.min_order_value) fail(409, "Coupon is not available");
  if (coupon.is_first_order) {
    const previousOrder = { customer_id: customerId, status: { $ne: "cancelled" } };
    if (await orderModel.exists(previousOrder).session(session) || await orderHistoryModel.exists(previousOrder).session(session)) {
      fail(409, "Coupon is valid only for a first order");
    }
    const previousOrder = { customer_id: customerId, status: { $ne: "cancelled" } };
    if (await orderModel.exists(previousOrder).session(session) || await orderHistoryModel.exists(previousOrder).session(session)) {
      fail(409, "Coupon is valid only for a first order");
    }
  }
  const discount = couponDiscount(coupon, subtotal);
  const reserved = await userCouponModel.updateOne(
    { user_id: customerId, coupon_id: couponId, status: "assigned" },
    { $set: { status: "reserved", reserved_at: new Date(), order_id: orderId } },
    { session },
  );
  const discount = couponDiscount(coupon, subtotal);
  const reserved = await userCouponModel.updateOne(
    { user_id: customerId, coupon_id: couponId, status: "assigned" },
    { $set: { status: "reserved", reserved_at: new Date(), order_id: orderId } },
    { session },
  );
  if (reserved.modifiedCount !== 1) fail(409, "Coupon is no longer available");
  return {
    discount,
    coupon: {
      coupon_id: coupon._id, code: coupon.code, type: coupon.type, value: coupon.value,
      discount_at_placement: discount, min_order_value: coupon.min_order_value ?? 0,
      ...(coupon.max_discount != null ? { max_discount: coupon.max_discount } : {}),
    },
  };
}

async function releaseCoupon(order, session) {
  if (!order.coupon?.coupon_id) return;
  const campaign = await couponModel.findById(order.coupon.coupon_id).select("end_date").session(session).lean();
  const expired = !campaign || (campaign.end_date && campaign.end_date <= new Date());
  await userCouponModel.updateOne(
    { user_id: order.customer_id, coupon_id: order.coupon.coupon_id, order_id: order._id, status: { $in: ["reserved", "used"] } },
    {
      $set: { status: expired ? "expired" : "assigned" },
      $unset: { reserved_at: 1, used_at: 1, order_id: 1 },
    },
    { session },
  );
}

async function repriceAfterRejection(order, session) {
  const cancelled = order.status === "cancelled";
  let coupon = cancelled ? undefined : order.coupon;
  if (coupon?.coupon_id && coupon.min_order_value == null) {
    const campaign = await couponModel.findById(coupon.coupon_id).select("min_order_value max_discount").session(session).lean();
    coupon = {
      ...coupon.toObject(),
      min_order_value: campaign?.min_order_value,
      max_discount: Math.min(campaign?.max_discount ?? Infinity, coupon.discount_at_placement ?? Infinity),
    };
  }
  const pricing = remainingOrderPricing(order, coupon);
  order.set("pricing", {
    ...order.pricing.toObject(),
    payable_at_placement: order.pricing.payable_at_placement ?? order.pricing.payable_amount,
    ...pricing,
  });
  if (order.coupon?.coupon_id && !pricing.coupon_discount) {
    await releaseCoupon(order, session);
    if (!cancelled) order.set("coupon", undefined);
  }
}

function enableDelivery(order) {
  if (order.status !== "out_for_delivery") return;
  const amount = order.pricing.payable_amount;
  if (order.payment_status === "pending" && !order.payment_id && onlinePayable(order.payment_method, amount) === 0) {
    if (amount > 0) {
      order.pricing.price_protection_discount = r2((order.pricing.price_protection_discount ?? 0) + amount);
      order.pricing.payable_amount = 0;
    }
    order.payment_status = "not_required";
  }
  if (!order.delivery.customer_otp?.generated_at) {
    order.delivery.customer_otp = otp();
    order.payment_enabled_at = new Date();
  }
}

async function matchOtp(order, challenge, code, label, session) {
  if (!isOtpCurrent(challenge) || challenge.verified_at || challenge.attempts >= otpAttemptLimit) {
    fail(409, `${label} OTP is unavailable`);
  }
  if (challenge.code === code) {
    challenge.verified_at = new Date();
    challenge.code = undefined;
    return true;
  }
  challenge.attempts += 1;
  // The caller reports an incorrect code after the attempt commits.
  await order.save({ session });
  return false;
  return {
    discount,
    coupon: {
      coupon_id: coupon._id, code: coupon.code, type: coupon.type, value: coupon.value,
      discount_at_placement: discount, min_order_value: coupon.min_order_value ?? 0,
      ...(coupon.max_discount != null ? { max_discount: coupon.max_discount } : {}),
    },
  };
}

async function releaseCoupon(order, session) {
  if (!order.coupon?.coupon_id) return;
  const campaign = await couponModel.findById(order.coupon.coupon_id).select("end_date").session(session).lean();
  const expired = !campaign || (campaign.end_date && campaign.end_date <= new Date());
  await userCouponModel.updateOne(
    { user_id: order.customer_id, coupon_id: order.coupon.coupon_id, order_id: order._id, status: { $in: ["reserved", "used"] } },
    {
      $set: { status: expired ? "expired" : "assigned" },
      $unset: { reserved_at: 1, used_at: 1, order_id: 1 },
    },
    { session },
  );
}

async function repriceAfterRejection(order, session) {
  const cancelled = order.status === "cancelled";
  let coupon = cancelled ? undefined : order.coupon;
  if (coupon?.coupon_id && coupon.min_order_value == null) {
    const campaign = await couponModel.findById(coupon.coupon_id).select("min_order_value max_discount").session(session).lean();
    coupon = {
      ...coupon.toObject(),
      min_order_value: campaign?.min_order_value,
      max_discount: Math.min(campaign?.max_discount ?? Infinity, coupon.discount_at_placement ?? Infinity),
    };
  }
  const pricing = remainingOrderPricing(order, coupon);
  order.set("pricing", {
    ...order.pricing.toObject(),
    payable_at_placement: order.pricing.payable_at_placement ?? order.pricing.payable_amount,
    ...pricing,
  });
  if (order.coupon?.coupon_id && !pricing.coupon_discount) {
    await releaseCoupon(order, session);
    if (!cancelled) order.set("coupon", undefined);
  }
}

function enableDelivery(order) {
  if (order.status !== "out_for_delivery") return;
  const amount = order.pricing.payable_amount;
  if (order.payment_status === "pending" && !order.payment_id && onlinePayable(order.payment_method, amount) === 0) {
    if (amount > 0) {
      order.pricing.price_protection_discount = r2((order.pricing.price_protection_discount ?? 0) + amount);
      order.pricing.payable_amount = 0;
    }
    order.payment_status = "not_required";
  }
  if (!order.delivery.customer_otp?.generated_at) {
    order.delivery.customer_otp = otp();
    order.payment_enabled_at = new Date();
  }
}

async function matchOtp(order, challenge, code, label, session) {
  if (!isOtpCurrent(challenge) || challenge.verified_at || challenge.attempts >= otpAttemptLimit) {
    fail(409, `${label} OTP is unavailable`);
  }
  if (challenge.code === code) {
    challenge.verified_at = new Date();
    challenge.code = undefined;
    return true;
  }
  challenge.attempts += 1;
  // The caller reports an incorrect code after the attempt commits.
  await order.save({ session });
  return false;
}

async function archiveIfTerminal(order, session) {
  if (!order || !["delivered", "cancelled"].includes(order.status)) return false;
  if (!order.shop_orders.every((shop) => terminalShopStatuses.has(shop.status))) return false;
  await orderHistoryModel.collection.replaceOne({ _id: order._id }, { ...order.toObject(), archived_at: new Date(), archive_reason: order.status }, { upsert: true, session });
  const deleted = await orderModel.deleteOne({ _id: order._id, status: order.status }, { session });
  if (deleted.deletedCount !== 1) fail(409, "Order changed during archival");
  return true;
}

async function paymentModelUpdateExpired(orderId, session) {
  const { default: paymentModel } = await import("../payment/payment.model.js");
  await paymentModel.updateMany({ order_id: orderId, status: "created" }, { $set: { status: "failed", failure_reason: "order_cancelled", payment_link_expires_at: new Date() } }, { session });
}

async function freeDeliveryPartner(partnerId, session) {
  if (!partnerId) return;
  await userModel.updateOne({ _id: partnerId, active_orders: { $gt: 0 } }, { $inc: { active_orders: -1 } }, { session });
  await userModel.updateOne({ _id: partnerId, active_orders: 0, delivery_partner_status: "busy" }, { $set: { delivery_partner_status: "available" } }, { session });
}

async function cancelOrder(order, { actorId, reason }, session) {
  for (const shop of activeShopOrders(order)) {
    for (const item of shop.items) await releaseInventory(item, session);
    shop.status = "cancelled";
    shop.timeline.push({ status: "cancelled", ...(actorId ? { by: actorId } : {}), ...(reason ? { note: reason } : {}) });
  }
  order.status = "cancelled";
  order.cancellation = {
    ...(actorId ? { cancelled_by: actorId } : {}),
    ...(reason ? { reason } : {}),
    cancelled_at: new Date(),
  };
  await order.save({ session });
  await paymentModelUpdateExpired(order._id, session);
  await releaseCoupon(order, session);
  await freeDeliveryPartner(order.delivery?.partner_id, session);
  await archiveIfTerminal(order, session);
}

export async function finalizeRefundCancellation({ orderId, adminId, reason, stockRecovered }, session) {
  const order = await orderModel.findOne({ _id: orderId, payment_status: "refunded", status: { $nin: ["delivered", "cancelled"] } }).session(session);
  if (!order) return;
  if (!stockRecovered && activeShopOrders(order).some((shop) => shop.pickup_otp?.verified_at)) return;
  await cancelOrder(order, { actorId: adminId, reason }, session);
}

function unpickedOrdersBefore(cutoff) {
  return {
    payment_status: "pending",
    status: { $in: ["processing", "accepted", "packed"] },
    createdAt: { $lte: cutoff },
    "shop_orders.status": { $nin: ["out_for_delivery", "delivered"] },
  };
}

export function createOrderService({ rewardService = createRewardService(), onlinePaymentAvailable = () => true, recordSellerDelivery } = {}) {
  const commissionPct = readPlatformCommission();
async function freeDeliveryPartner(partnerId, session) {
  if (!partnerId) return;
  await userModel.updateOne({ _id: partnerId, active_orders: { $gt: 0 } }, { $inc: { active_orders: -1 } }, { session });
  await userModel.updateOne({ _id: partnerId, active_orders: 0, delivery_partner_status: "busy" }, { $set: { delivery_partner_status: "available" } }, { session });
}

async function cancelOrder(order, { actorId, reason }, session) {
  for (const shop of activeShopOrders(order)) {
    for (const item of shop.items) await releaseInventory(item, session);
    shop.status = "cancelled";
    shop.timeline.push({ status: "cancelled", ...(actorId ? { by: actorId } : {}), ...(reason ? { note: reason } : {}) });
  }
  order.status = "cancelled";
  order.cancellation = {
    ...(actorId ? { cancelled_by: actorId } : {}),
    ...(reason ? { reason } : {}),
    cancelled_at: new Date(),
  };
  await order.save({ session });
  await paymentModelUpdateExpired(order._id, session);
  await releaseCoupon(order, session);
  await freeDeliveryPartner(order.delivery?.partner_id, session);
  await archiveIfTerminal(order, session);
}

export async function finalizeRefundCancellation({ orderId, adminId, reason, stockRecovered }, session) {
  const order = await orderModel.findOne({ _id: orderId, payment_status: "refunded", status: { $nin: ["delivered", "cancelled"] } }).session(session);
  if (!order) return;
  if (!stockRecovered && activeShopOrders(order).some((shop) => shop.pickup_otp?.verified_at)) return;
  await cancelOrder(order, { actorId: adminId, reason }, session);
}

function unpickedOrdersBefore(cutoff) {
  return {
    payment_status: "pending",
    status: { $in: ["processing", "accepted", "packed"] },
    createdAt: { $lte: cutoff },
    "shop_orders.status": { $nin: ["out_for_delivery", "delivered"] },
  };
}

export function createOrderService({ rewardService = createRewardService(), onlinePaymentAvailable = () => true, recordSellerDelivery } = {}) {
  const commissionPct = readPlatformCommission();
  return {
    async place(customerId, input, suppliedKey) {
      const idempotencyKey = suppliedKey?.trim();
      if (suppliedKey !== undefined && !idempotencyKey) fail(400, "Idempotency key cannot be blank");
      const fingerprint = idempotencyKey ? requestFingerprint(input) : undefined;
      const filter = { customer_id: customerId, idempotency_key: idempotencyKey };
      async function findReplay(session = null) {
        if (!idempotencyKey) return undefined;
        const existing = await orderModel.findOne(filter).session(session).lean()
          ?? await orderHistoryModel.findOne(filter).session(session).lean();
        if (existing) assertIdempotentReplay(existing.idempotency_fingerprint
          ? existing.idempotency_fingerprint === fingerprint
          : existing.payment_method === input.payment_method);
        return existing;
      }
      const replay = await findReplay();
      if (replay) return customerOrderResponse(replay);
      try {
        const order = await runInTransaction(async (session) => {
          const existing = await findReplay(session);
          if (existing) return existing;
          const customer = await userModel.findOne({ _id: customerId, is_deleted: false }).session(session);
          if (!customer) fail(404, "Customer not found");
          const cart = await cartModel.findOne({ user_id: customerId }).session(session);
          if (!cart?.items?.length) fail(400, "Cart is empty");
          const address = await resolveAddress(customer, input.address, session);
          const lines = [];
          for (const line of cart.items) lines.push(await resolveLine(line, session));
          for (const line of lines) await reserveInventory(line.snapshot, session);
          const shopOrders = buildShopOrders(lines, customerId, commissionPct);
          const subtotal = r2(shopOrders.reduce((sum, shop) => sum + shop.items_total, 0));
          const orderId = new Types.ObjectId();
          const couponData = await reserveCoupon(customerId, input.coupon_id, subtotal, orderId, session);
          const fee = deliveryFee();
          const balance = r2(Math.max(0, subtotal + fee - couponData.discount));
          const payableAmount = onlinePayable(input.payment_method, balance);
          if (input.payment_method === "online" && payableAmount > 0 && !onlinePaymentAvailable()) {
            fail(503, "Online payment is currently unavailable");
          }
          const [created] = await orderModel.create([{
            _id: orderId, order_number: orderNumber(), customer_id: customerId,
            ...(idempotencyKey ? { idempotency_key: idempotencyKey, idempotency_fingerprint: fingerprint } : {}),
            customer_snapshot: { name: [customer.first_name, customer.last_name].filter(Boolean).join(" "), phone: customer.user_phone_no },
            delivery_address: address, shop_orders: shopOrders, status: "processing",
            pricing: {
              items_total_original: subtotal, items_total: subtotal, delivery_fee: fee,
              coupon_discount: couponData.discount, platform_coupon_cost: couponData.discount,
              ...(balance > payableAmount ? { price_protection_discount: balance } : {}),
              payable_at_placement: payableAmount, payable_amount: payableAmount,
            },
            ...(couponData.coupon ? { coupon: couponData.coupon } : {}),
            payment_method: input.payment_method, payment_status: "pending",
          }], { session });
          const cleared = await cartModel.updateOne({ _id: cart._id }, { $set: { items: [] } }, { session });
          if (cleared.modifiedCount !== 1) fail(409, "Cart changed during checkout");
          return created.toObject();
        });
        return customerOrderResponse(order);
      } catch (error) {
        if (idempotencyKey && error?.code === 11000) {
          const existing = await findReplay();
          if (existing) return customerOrderResponse(existing);
        }
        throw error;
      }
    },

    async preview(customerId) {
      const cart = await cartModel.findOne({ user_id: customerId }).lean();
      if (!cart?.items?.length) fail(400, "Cart is empty");
      const lines = [];
      for (const line of cart.items) lines.push(await resolveLine(line));
      const shopOrders = buildShopOrders(lines, customerId, commissionPct);
      const shopOrders = buildShopOrders(lines, customerId, commissionPct);
      const subtotal = r2(shopOrders.reduce((sum, shop) => sum + shop.items_total, 0));
      return { shops: shopOrders.map((shop) => ({ shop_id: shop.shop_id, items: shop.items, items_total: shop.items_total })), items_total: subtotal, delivery_fee: deliveryFee(), coupon_discount: 0, payable_amount: r2(subtotal + deliveryFee()) };
    },

    async listCustomer(customerId, query) {
      const paging = pagination(query);
      const [orders, total] = await Promise.all([
        orderModel.find({ customer_id: customerId }).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit).lean(),
        orderModel.countDocuments({ customer_id: customerId }),
      ]);
      return pageData(orders.map(customerOrderResponse), total, paging);
    },
    async listHistory(customerId, query) {
      const paging = pagination(query);
      const [orders, total] = await Promise.all([
        orderHistoryModel.find({ customer_id: customerId }).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit).lean(),
        orderHistoryModel.countDocuments({ customer_id: customerId }),
      ]);
      return pageData(orders.map(customerOrderResponse), total, paging);
    },
    async customerDetail(customerId, orderId) {
      const order = await orderModel.findOne({ _id: orderId, customer_id: customerId }).lean() ?? await orderHistoryModel.findOne({ _id: orderId, customer_id: customerId }).lean();
      if (!order) fail(404, "Order not found");
      return customerOrderResponse(order);
    },
    async listSeller(sellerId, query) {
      const paging = pagination(query);
      const filter = { "shop_orders.seller_id": sellerId };
      const [orders, total] = await Promise.all([
        orderModel.find(filter).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit).lean(),
        orderModel.countDocuments(filter),
      ]);
      return pageData(orders.map((order) => sellerOrderResponse(order, sellerId)), total, paging);
    },
    async sellerEarnings(sellerId, query) {
      const paging = pagination(query);
      const match = { status: "delivered", payment_status: { $in: ["paid", "not_required"] }, "shop_orders.seller_id": new Types.ObjectId(sellerId) };
      if (query?.period === "today") match["delivery.delivered_at"] = kolkataDayRange();
      const match = { status: "delivered", payment_status: { $in: ["paid", "not_required"] }, "shop_orders.seller_id": new Types.ObjectId(sellerId) };
      if (query?.period === "today") match["delivery.delivered_at"] = kolkataDayRange();
      const [result] = await orderHistoryModel.aggregate([
        { $match: match },
        { $match: match },
        { $unwind: "$shop_orders" },
        { $match: { "shop_orders.seller_id": new Types.ObjectId(sellerId), "shop_orders.status": "delivered" } },
        { $project: { _id: 0, order_id: "$_id", order_number: 1, shop_order_id: "$shop_orders._id", amount: "$shop_orders.seller_earning" } },
        { $facet: { items: [{ $sort: { order_number: -1 } }, { $skip: paging.skip }, { $limit: paging.limit }], totals: [{ $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } }] } },
      ]);
      const totals = result?.totals?.[0] ?? { total: 0, count: 0 };
      return { ...pageData(result?.items ?? [], totals.count, paging), total: r2(totals.total) };
    },

    async cancel(customerId, orderId, reason) {
      return runInTransaction(async (session) => {
        const order = await orderModel.findOne({ _id: orderId, customer_id: customerId }).session(session);
        if (!order || ["delivered", "cancelled"].includes(order.status)) fail(404, "Order not found");
        if (["paid", "refunded"].includes(order.payment_status)) fail(409, "Contact customer care to cancel a paid order");
        if (order.payment_method === "online" && order.payment_status === "pending" && order.payment_id) {
          fail(409, "Online payment must be verified before this order can be cancelled");
        }
        if (["paid", "refunded"].includes(order.payment_status)) fail(409, "Contact customer care to cancel a paid order");
        if (order.payment_method === "online" && order.payment_status === "pending" && order.payment_id) {
          fail(409, "Online payment must be verified before this order can be cancelled");
        }
        if (order.shop_orders.some((shop) => ["packed", "out_for_delivery", "delivered"].includes(shop.status))) fail(409, "Order can no longer be cancelled");
        await cancelOrder(order, { actorId: customerId, reason }, session);
        await cancelOrder(order, { actorId: customerId, reason }, session);
        return customerOrderResponse(order.toObject());
      });
    },

    async expireUnpickedOrders(cutoff, { signal, onError }) {
      const eligible = unpickedOrdersBefore(cutoff);
      const candidates = orderModel.find(eligible).select("_id").lean().cursor({ batchSize: 100 });
      for await (const { _id } of candidates) {
        if (signal.aborted) break;
        try {
          await runInTransaction(async (session) => {
            const order = await orderModel.findOne({ ...eligible, _id }).session(session);
            if (order) await cancelOrder(order, { reason: "Pickup deadline expired" }, session);
          });
        } catch (error) {
          onError(error, _id);
        }
      }
    },

    async expireUnpickedOrders(cutoff, { signal, onError }) {
      const eligible = unpickedOrdersBefore(cutoff);
      const candidates = orderModel.find(eligible).select("_id").lean().cursor({ batchSize: 100 });
      for await (const { _id } of candidates) {
        if (signal.aborted) break;
        try {
          await runInTransaction(async (session) => {
            const order = await orderModel.findOne({ ...eligible, _id }).session(session);
            if (order) await cancelOrder(order, { reason: "Pickup deadline expired" }, session);
          });
        } catch (error) {
          onError(error, _id);
        }
      }
    },

    async sellerTransition(sellerId, { order_id: orderId, shop_order_id: shopOrderId }, status, reason) {
      ensureId(orderId, "order id"); ensureId(shopOrderId, "shop order id");
      return runInTransaction(async (session) => {
        const order = await orderModel.findOne({ _id: orderId, "shop_orders._id": shopOrderId }).session(session);
        const shopOrder = order?.shop_orders.id(shopOrderId);
        if (!shopOrder || String(shopOrder.seller_id) !== String(sellerId)) fail(404, "Shop order not found");
        const allowed = status === "accepted" ? shopOrder.status === "processing" : status === "packed" ? shopOrder.status === "accepted" : ["processing", "accepted"].includes(shopOrder.status);
        if (!allowed) fail(409, "Shop order cannot transition to this status");
        if (status === "rejected") {
          if (order.payment_status !== "pending") fail(409, "Shop order can no longer be repriced");
          for (const item of shopOrder.items) await releaseInventory(item, session);
          if (order.payment_status !== "pending") fail(409, "Shop order can no longer be repriced");
          for (const item of shopOrder.items) await releaseInventory(item, session);
        }
        shopOrder.status = status;
        if (status === "rejected") shopOrder.rejection_reason = reason;
        if (status === "packed") shopOrder.pickup_otp = otp();
        if (status === "packed") shopOrder.pickup_otp = otp();
        shopOrder.timeline.push({ status, by: sellerId, ...(reason ? { note: reason } : {}) });
        order.status = deriveParentStatus(order);
        if (status === "rejected") await repriceAfterRejection(order, session);
        enableDelivery(order);
        if (status === "rejected") await repriceAfterRejection(order, session);
        enableDelivery(order);
        await order.save({ session });
        await archiveIfTerminal(order, session);
        return sellerOrderResponse(order.toObject(), sellerId);
      });
    },

    async availableTasks(query) {
      const paging = pagination(query);
      const filter = { "delivery.partner_id": null, "shop_orders.status": "packed" };
      const [orders, total] = await Promise.all([
        orderModel.find(filter).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit).lean(),
        orderModel.countDocuments(filter),
      ]);
      return pageData(orders.map(deliveryOrderResponse), total, paging);
    },
    async myTasks(partnerId, query) {
      const paging = pagination(query);
      const filter = { "delivery.partner_id": partnerId };
      const [orders, total] = await Promise.all([
        orderModel.find(filter).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit).lean(),
        orderModel.countDocuments(filter),
      ]);
      return pageData(orders.map(deliveryOrderResponse), total, paging);
    },
    async deliveryEarnings(partnerId, query) {
      const paging = pagination(query);
      const [result] = await deliveryEarningModel.aggregate([
        { $match: { delivery_partner_id: new Types.ObjectId(partnerId) } },
        { $project: { _id: 0, order_id: 1, amount: 1 } },
        { $facet: { items: [{ $sort: { order_id: -1 } }, { $skip: paging.skip }, { $limit: paging.limit }], totals: [{ $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } }] } },
      ]);
      const totals = result?.totals?.[0] ?? { total: 0, count: 0 };
      return { ...pageData(result?.items ?? [], totals.count, paging), total: r2(totals.total) };
    },

    async setDeliveryEarning(orderId, earningAmount) {
      const order = await orderModel.findOneAndUpdate(
        { _id: orderId, status: { $nin: ["delivered", "cancelled"] } },
        { $set: { "delivery.earning_amount": earningAmount } },
        { returnDocument: "after", runValidators: true },
      );
      if (!order) fail(404, "Order not found");
      return { order_id: order._id, earning_amount: order.delivery.earning_amount };
    },

    async acceptTask(partnerId, orderId) {
      return runInTransaction(async (session) => {
        const partner = await userModel.updateOne({ _id: partnerId, user_type: "delivery_partner", is_deleted: false, delivery_partner_status: "available" }, { $inc: { active_orders: 1 }, $set: { delivery_partner_status: "busy" } }, { session });
        if (partner.modifiedCount !== 1) fail(409, "Delivery partner is unavailable");
        const order = await orderModel.findOneAndUpdate({ _id: orderId, "delivery.partner_id": null, "shop_orders.status": "packed" }, { $set: { "delivery.partner_id": partnerId, "delivery.assigned_at": new Date() } }, { returnDocument: "after", session });
        if (!order) fail(409, "Delivery task is unavailable");
        return deliveryOrderResponse(order.toObject());
      });
    },

    async refreshPickupOtp(sellerId, { order_id: orderId, shop_order_id: shopOrderId }) {
      return runInTransaction(async (session) => {
        const order = await orderModel.findById(orderId).session(session);
        const shop = order?.shop_orders.id(shopOrderId);
        if (!shop || String(shop.seller_id) !== String(sellerId)) fail(404, "Shop order not found");
        if (shop.status !== "packed") fail(409, "Pickup is unavailable");
        if (!isOtpCurrent(shop.pickup_otp) || shop.pickup_otp.attempts >= otpAttemptLimit) {
          shop.pickup_otp = otp();
          await order.save({ session });
        }
        return otpResponse("pickup_otp", shop.pickup_otp);
      });
    },

    async refreshCustomerOtp(customerId, orderId) {
      return runInTransaction(async (session) => {
        const order = await orderModel.findOne({ _id: orderId, customer_id: customerId }).session(session);
        if (!order) fail(404, "Order not found");
        const challenge = order.delivery?.customer_otp;
        if (order.status !== "out_for_delivery" || challenge?.verified_at) fail(409, "Customer OTP is unavailable");
        if (!isOtpCurrent(challenge) || challenge.attempts >= otpAttemptLimit) {
          order.delivery.customer_otp = otp();
          await order.save({ session });
        }
        return otpResponse("customer_otp", order.delivery.customer_otp);
      });
    },

    async refreshPickupOtp(sellerId, { order_id: orderId, shop_order_id: shopOrderId }) {
      return runInTransaction(async (session) => {
        const order = await orderModel.findById(orderId).session(session);
        const shop = order?.shop_orders.id(shopOrderId);
        if (!shop || String(shop.seller_id) !== String(sellerId)) fail(404, "Shop order not found");
        if (shop.status !== "packed") fail(409, "Pickup is unavailable");
        if (!isOtpCurrent(shop.pickup_otp) || shop.pickup_otp.attempts >= otpAttemptLimit) {
          shop.pickup_otp = otp();
          await order.save({ session });
        }
        return otpResponse("pickup_otp", shop.pickup_otp);
      });
    },

    async refreshCustomerOtp(customerId, orderId) {
      return runInTransaction(async (session) => {
        const order = await orderModel.findOne({ _id: orderId, customer_id: customerId }).session(session);
        if (!order) fail(404, "Order not found");
        const challenge = order.delivery?.customer_otp;
        if (order.status !== "out_for_delivery" || challenge?.verified_at) fail(409, "Customer OTP is unavailable");
        if (!isOtpCurrent(challenge) || challenge.attempts >= otpAttemptLimit) {
          order.delivery.customer_otp = otp();
          await order.save({ session });
        }
        return otpResponse("customer_otp", order.delivery.customer_otp);
      });
    },

    async verifyPickup(partnerId, { order_id: orderId, shop_order_id: shopOrderId }, code) {
      const verified = await runInTransaction(async (session) => {
      const verified = await runInTransaction(async (session) => {
        const order = await orderModel.findOne({ _id: orderId, "delivery.partner_id": partnerId }).session(session);
        const shopOrder = order?.shop_orders.id(shopOrderId);
        if (!shopOrder || shopOrder.status !== "packed") fail(409, "Pickup is unavailable");
        if (!await matchOtp(order, shopOrder.pickup_otp, code, "Pickup", session)) return null;
        shopOrder.status = "out_for_delivery";
        shopOrder.timeline.push({ status: "out_for_delivery", by: partnerId });
        if (!await matchOtp(order, shopOrder.pickup_otp, code, "Pickup", session)) return null;
        shopOrder.status = "out_for_delivery";
        shopOrder.timeline.push({ status: "out_for_delivery", by: partnerId });
        order.status = deriveParentStatus(order);
        enableDelivery(order);
        await order.save({ session });
        return deliveryOrderResponse(order.toObject());
        enableDelivery(order);
        await order.save({ session });
        return deliveryOrderResponse(order.toObject());
      });
      if (!verified) fail(400, "Invalid pickup OTP");
      return verified;
      if (!verified) fail(400, "Invalid pickup OTP");
      return verified;
    },

    async verifyCustomerOtp(partnerId, orderId, code) {
      const verified = await runInTransaction(async (session) => {
        const order = await orderModel.findOne({ _id: orderId, "delivery.partner_id": partnerId, status: "out_for_delivery" }).session(session);
        if (!await matchOtp(order, order?.delivery?.customer_otp, code, "Customer", session)) return null;
        await order.save({ session });
        return deliveryOrderResponse(order.toObject());
      });
      if (!verified) fail(400, "Invalid customer OTP");
      return verified;
      const verified = await runInTransaction(async (session) => {
        const order = await orderModel.findOne({ _id: orderId, "delivery.partner_id": partnerId, status: "out_for_delivery" }).session(session);
        if (!await matchOtp(order, order?.delivery?.customer_otp, code, "Customer", session)) return null;
        await order.save({ session });
        return deliveryOrderResponse(order.toObject());
      });
      if (!verified) fail(400, "Invalid customer OTP");
      return verified;
    },

    async completeDelivery(partnerId, orderId) {
      const delivered = await runInTransaction(async (session) => {
        const order = await orderModel.findOne({ _id: orderId, "delivery.partner_id": partnerId, status: "out_for_delivery" }).session(session);
        if (order?.refund_pending) fail(409, "Resolve the pending refund before delivery");
        if (order) enableDelivery(order);
        if (!order?.delivery.customer_otp?.verified_at || !["paid", "not_required"].includes(order.payment_status)) {
          fail(409, "Customer OTP and payment are required");
        }
        for (const shop of activeShopOrders(order)) {
          if (shop.status !== "out_for_delivery") fail(409, "All shop orders must be out for delivery");
          for (const item of shop.items) await consumeInventory(item, session);
          shop.status = "delivered";
          shop.timeline.push({ status: "delivered", by: partnerId });
        }
        const order = await orderModel.findOne({ _id: orderId, "delivery.partner_id": partnerId, status: "out_for_delivery" }).session(session);
        if (order?.refund_pending) fail(409, "Resolve the pending refund before delivery");
        if (order) enableDelivery(order);
        if (!order?.delivery.customer_otp?.verified_at || !["paid", "not_required"].includes(order.payment_status)) {
          fail(409, "Customer OTP and payment are required");
        }
        for (const shop of activeShopOrders(order)) {
          if (shop.status !== "out_for_delivery") fail(409, "All shop orders must be out for delivery");
          for (const item of shop.items) await consumeInventory(item, session);
          shop.status = "delivered";
          shop.timeline.push({ status: "delivered", by: partnerId });
        }
        order.status = "delivered"; order.delivery.delivered_at = new Date();
        if (order.coupon?.coupon_id) {
          await userCouponModel.updateOne(
            { user_id: order.customer_id, coupon_id: order.coupon.coupon_id, order_id: order._id, status: "reserved" },
            { $set: { status: "used", used_at: new Date() } },
            { session },
          );
        }
        if (order.coupon?.coupon_id) {
          await userCouponModel.updateOne(
            { user_id: order.customer_id, coupon_id: order.coupon.coupon_id, order_id: order._id, status: "reserved" },
            { $set: { status: "used", used_at: new Date() } },
            { session },
          );
        }
        const reward = await rewardService.awardForOrder(order, { session });
        if (reward) order.reward_awarded_at = new Date();
        await order.save({ session });
        await deliveryEarningModel.create([{ delivery_partner_id: partnerId, order_id: order._id, amount: order.delivery.earning_amount ?? 0 }], { session });
        if (recordSellerDelivery) await recordSellerDelivery(order, session);
        await freeDeliveryPartner(partnerId, session);
        if (recordSellerDelivery) await recordSellerDelivery(order, session);
        await freeDeliveryPartner(partnerId, session);
        await archiveIfTerminal(order, session); return deliveryOrderResponse(order.toObject());
      });
      return delivered;
    },
  };
}
