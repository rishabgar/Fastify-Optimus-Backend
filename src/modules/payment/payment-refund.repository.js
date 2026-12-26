import paymentRefundModel from "./payment-refund.model.js";
import { Types } from "mongoose";
import paymentModel from "./payment.model.js";
import orderModel from "../order/order.model.js";
import { userModel } from "../user/index.js";

export const paymentRefundRepository = {
  adminExists(adminId) {
    return userModel.exists({ _id: adminId, user_type: "admin", is_deleted: false });
  },
  findByKey(orderId, key, session) {
    return paymentRefundModel.findOne({ order_id: orderId, idempotency_key: key }).session(session ?? null).lean();
  },

  findById(id, merchantOrderId, environment) {
    return paymentRefundModel.findOne({ _id: id, merchant_order_id: merchantOrderId, environment }).lean();
  },

  findForOrder(orderId, id, environment, session) {
    return paymentRefundModel.findOne({ _id: id, order_id: orderId, environment }).session(session ?? null).lean();
  },

  lockPayment(paymentId, session) {
    return paymentModel.findOneAndUpdate({ _id: paymentId, status: { $in: ["paid", "partially_refunded"] } },
      { $inc: { refund_revision: 1 } }, { session, returnDocument: "after" });
  },

  holdDelivery(orderId, session) {
    return orderModel.updateOne({ _id: orderId }, { $set: { refund_pending: true } }, { session });
  },

  releaseDelivery(orderId, fullRefund, session) {
    return orderModel.updateOne({ _id: orderId }, {
      $unset: { refund_pending: 1 }, ...(fullRefund ? { $set: { payment_status: "refunded" } } : {}),
    }, { session });
  },

  priorRefunds(paymentId, session) {
    return paymentRefundModel.find({ payment_id: paymentId, status: { $in: ["prepared", "pending", "success"] } })
      .select("status amount_paise delivery_fee_refund_paise items.item_id items.quantity").session(session).lean();
  },

  async create(fields, session) {
    const [record] = await paymentRefundModel.create([fields], { session });
    return record.toObject();
  },

  updateStatus(id, fields, session) {
    return paymentRefundModel.findOneAndUpdate({ _id: id, status: { $in: ["prepared", "pending"] } },
      { $set: fields }, { returnDocument: "after", session }).lean();
  },

  async successTotal(paymentId, session) {
    const [total] = await paymentRefundModel.aggregate([
      { $match: { payment_id: paymentId, status: "success" } },
      { $group: { _id: null, amount: { $sum: "$amount_paise" } } },
    ]).session(session);
    return total?.amount ?? 0;
  },
};

export function listSellerRefundAdjustments(sellerId, orderIds) {
  const seller = new Types.ObjectId(sellerId);
  return paymentRefundModel.aggregate([
    { $match: { order_id: { $in: orderIds }, status: "success", "items.seller_id": seller } },
    { $unwind: "$items" },
    { $match: { "items.seller_id": seller } },
    { $group: {
      _id: "$items.shop_order_id",
      reversal: { $sum: "$items.seller_reversal_paise" },
      platform_reversal: { $sum: "$items.platform_reversal_paise" },
    } },
  ]);
}
