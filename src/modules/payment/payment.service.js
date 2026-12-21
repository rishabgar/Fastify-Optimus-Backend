import { Types } from "mongoose";
import { HttpError } from "../../shared/http/http-error.js";
import { runInTransaction } from "../../shared/database/transaction.js";
import { createCashfreeClient } from "./cashfree.client.js";
import { createOnlinePaymentService } from "./online-payment.service.js";
import { paymentRepository as repository } from "./payment.repository.js";
import { createSellerFundingSnapshot } from "./seller-funding.js";
import { createPaymentRefundService } from "./payment-refund.service.js";

export async function readCapturedSellerFunding(order, session) {
  if (order.payment_status !== "paid" || !order.payment_id) return undefined;
  const payment = await repository.getAttempt(order.payment_id, session);
  if (!["paid", "partially_refunded"].includes(payment?.status) || !payment.order_id.equals(order._id)) return undefined;
  return payment;
}

function paymentResponse(payment) {
  return {
    _id: payment._id, order_id: payment.order_id, method: payment.method, amount: payment.amount,
    currency: payment.currency, status: payment.status, paid_via: payment.paid_via, paid_at: payment.paid_at,
  };
}

export function createPaymentService({ environment, cashfreeClient = createCashfreeClient({ environment }), applyEasySplitEvent, holdSplitForRefund, refundAdminIds = [], finalizeRefundCancellation } = {}) {
  const refundService = holdSplitForRefund ? createPaymentRefundService({ client: cashfreeClient, holdSplitForRefund, allowedAdmins: refundAdminIds, finalizeRefundCancellation }) : undefined;
  const online = createOnlinePaymentService(cashfreeClient, applyEasySplitEvent ? (event) => event?.type === "REFUND_STATUS_WEBHOOK"
    ? refundService?.applyProviderEvent(event) ?? { ignored: true } : applyEasySplitEvent(event) : undefined);
  return {
    async status(customerId, orderId) {
      let order = await repository.orderForCustomer(customerId, orderId);
      if (!order) throw new HttpError(404, "Order not found");
      if (order.status === "out_for_delivery" && order.payment_method === "online" && order.payment_status === "pending" && order.payment_id) {
        await online.reconcile(order);
        order = await repository.orderForCustomer(customerId, orderId);
      }
      const payment = order.payment_id ? await repository.getAttempt(order.payment_id) : null;
      return {
        order_status: order.status,
        payment_method: order.payment_method,
        payment_status: payment?.status === "refunded" ? "refunded" : order.payment_status,
        ...(payment?.paid_via ? { paid_via: payment.paid_via } : {}),
        ...(payment?.paid_at ? { paid_at: payment.paid_at } : {}),
      };
    },

    createOnlineLink: online.createLink,
    createAdminRefund: refundAdminIds.length ? refundService?.createAdminRefund : undefined,
    getAdminRefund: refundAdminIds.length ? refundService?.getAdminRefund : undefined,

    async confirmCash(partnerId, orderId) {
      return runInTransaction(async (session) => {
        const filter = { _id: orderId, "delivery.partner_id": partnerId, payment_method: "cod" };
        const order = await repository.activeOrder(filter, session) ?? await repository.archivedOrder(filter, session);
        if (order?.payment_status === "paid" && order.payment_id) {
          const payment = await repository.getAttempt(order.payment_id, session);
          if (payment?.paid_via === "delivery_partner_cash") return paymentResponse(payment);
        }
        if (order?.status !== "out_for_delivery" || order.payment_status !== "pending"
          || !order.delivery.customer_otp?.verified_at || order.pricing.payable_amount <= 0) {
          throw new HttpError(409, "Cash collection is not allowed");
        }
        const paidAt = new Date();
        const paymentId = new Types.ObjectId();
        order.payment_status = "paid";
        order.paid_at = paidAt;
        order.payment_id = paymentId;
        await order.save({ session });
        const payment = await repository.createAttempt({
          _id: paymentId,
          order_id: order._id, customer_id: order.customer_id, method: "cod", amount: order.pricing.payable_amount,
          status: "paid", paid_via: "delivery_partner_cash", confirmed_by: partnerId,
          confirmed_via: "delivery_partner", paid_at: paidAt,
          ...(applyEasySplitEvent ? { seller_funding: createSellerFundingSnapshot(order) } : {}),
        }, session);
        return paymentResponse(payment);
      });
    },

    handleCashfreeWebhook: online.webhook,
  };
}
