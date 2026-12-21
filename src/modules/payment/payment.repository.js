import orderHistoryModel from "../order/order-history.model.js";
import orderModel from "../order/order.model.js";
import paymentEventModel from "./payment-event.model.js";
import paymentModel from "./payment.model.js";

export const paymentRepository = {
  activeOrder(filter, session) {
    return orderModel.findOne(filter).session(session ?? null);
  },

  archivedOrder(filter, session) {
    return orderHistoryModel.findOne(filter).session(session);
  },

  async orderForCustomer(customerId, orderId) {
    const filter = { _id: orderId, customer_id: customerId };
    const fields = "status order_number payment_id payment_status payment_method pricing.payable_amount";
    return await orderModel.findOne(filter).select(fields).lean()
      ?? await orderHistoryModel.findOne(filter).select(fields).lean();
  },

  async merchantTarget(merchantOrderId) {
    const attempt = await paymentModel.findOne({ "gateway.merchant_order_id": merchantOrderId }).select("_id order_id").lean();
    if (attempt) return { orderId: attempt.order_id, attemptId: attempt._id };

    const filter = { order_number: merchantOrderId, payment_method: "online" };
    const order = await orderModel.findOne(filter).select("_id").lean()
      ?? await orderHistoryModel.findOne(filter).select("_id").lean();
    if (!order) return null;

    const legacy = await paymentModel.findOne({
      order_id: order._id, method: "online", "gateway.provider": "cashfree",
      "gateway.merchant_order_id": { $exists: false },
    }).sort({ _id: -1 }).select("_id").lean();
    return { orderId: order._id, attemptId: legacy?._id };
  },

  getAttempt(paymentId, session) {
    return paymentModel.findById(paymentId).session(session ?? null);
  },

  latestOnlineAttempt(orderId, session) {
    return paymentModel.findOne({ order_id: orderId, method: "online", status: "created" }).sort({ _id: -1 }).session(session);
  },

  async createAttempt(fields, session) {
    const [attempt] = await paymentModel.create([fields], { session });
    return attempt;
  },

  saveSession(paymentId, fields) {
    return paymentModel.findOneAndUpdate(
      { _id: paymentId, status: "created", failure_reason: { $exists: false } },
      { $set: fields },
      { returnDocument: "after" },
    );
  },

  findEvent(eventKey, session) {
    return paymentEventModel.findById(eventKey).session(session ?? null).lean();
  },

  async recordEvent(fields, session) {
    await paymentEventModel.create([fields], { session });
  },
};
