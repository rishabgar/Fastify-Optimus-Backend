import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import { runInTransaction } from "../../shared/database/transaction.js";
import { HttpError } from "../../shared/http/http-error.js";
import { CASHFREE_MIN_AMOUNT } from "./payment.constants.js";
import { paymentRepository as repository } from "./payment.repository.js";
import { createSellerFundingSnapshot } from "./seller-funding.js";

const terminalUnpaid = new Set(["FAILED", "USER_DROPPED", "CANCELLED", "VOID"]);
const closedGatewayOrders = new Set(["EXPIRED", "TERMINATED"]);

function fail(statusCode, message) {
  throw new HttpError(statusCode, message);
}

function isPayable(order) {
  return order?.status === "out_for_delivery" && order.payment_method === "online"
    && order.payment_status === "pending" && order.pricing.payable_amount >= CASHFREE_MIN_AMOUNT;
}

function sameAmount(value, amount) {
  return typeof value === "number" && Number.isFinite(value) && value === amount;
}

function providerId(value) {
  return (typeof value === "string" && /^\d+$/.test(value)) || (Number.isSafeInteger(value) && value > 0)
    ? String(value)
    : undefined;
}

function linkResponse(attempt) {
  return {
    payment_id: attempt._id,
    gateway_order_id: attempt.gateway.gateway_order_id,
    payment_session_id: attempt.gateway.payment_session_id,
    expires_at: attempt.payment_link_expires_at,
    cashfree_mode: attempt.gateway.environment === "production" ? "production" : "sandbox",
  };
}

export function createOnlinePaymentService(client, applyEasySplitEvent) {
  const environment = client.environment ?? "development";
  const eventKey = (id) => `${environment}:${id}`;

  async function reserveAttempt(customerId, orderId, replaceId) {
    return runInTransaction(async (session) => {
      const order = await repository.activeOrder({ _id: orderId, customer_id: customerId }, session);
      if (!order) fail(404, "Order not found");
      if (!isPayable(order)) fail(409, "Online payment is not available");

      let attempt = order.payment_id
        ? await repository.getAttempt(order.payment_id, session)
        : await repository.latestOnlineAttempt(order._id, session);
      const replacing = replaceId && attempt?._id.equals(replaceId);
      if (attempt?.gateway.environment && attempt.gateway.environment !== environment) {
        fail(409, "This payment session belongs to another Cashfree environment");
      }
      if (attempt && (attempt.method !== "online" || attempt.status !== "created" || attempt.failure_reason)) {
        fail(409, "Online payment is unavailable while the payment is reviewed");
      }
      if (replacing) {
        attempt.status = "failed";
        attempt.failure_reason = "cashfree_session_expired";
        await attempt.save({ session });
      }
      if (!attempt || replacing) {
        const staleId = attempt?._id;
        const id = new Types.ObjectId();
        order.payment_id = id;
        await order.save({ session });
        attempt = await repository.createAttempt({
          _id: id, order_id: order._id, customer_id: customerId, method: "online",
          amount: order.pricing.payable_amount, currency: "INR", idempotency_key: randomUUID(),
          ...(applyEasySplitEvent ? { seller_funding: createSellerFundingSnapshot(order) } : {}),
          gateway: {
            provider: "cashfree",
            environment,
            merchant_order_id: staleId ? `${order.order_number}-${id}` : order.order_number,
          },
          payment_link_expires_at: client.sessionExpiry(),
        }, session);
      } else if (!attempt.gateway.merchant_order_id) {
        attempt.gateway.merchant_order_id = order.order_number;
        attempt.idempotency_key ??= randomUUID();
        attempt.payment_link_expires_at ??= client.sessionExpiry();
        await attempt.save({ session });
      }
      if (!order.payment_id?.equals(attempt._id)) {
        order.payment_id = attempt._id;
        await order.save({ session });
      }
      if (!sameAmount(attempt.amount, order.pricing.payable_amount)) fail(409, "Online payment amount changed");
      return { order, attempt };
    });
  }

  async function applyCapture(target, merchantOrderId, remote, { providerEventId, fromWebhook = false } = {}) {
    const id = providerId(remote?.cf_payment_id);
    if (!id || remote.order_id !== merchantOrderId || remote.payment_status !== "SUCCESS" || remote.is_captured !== true) {
      fail(502, "Payment provider has not confirmed the capture");
    }
    try {
      return await runInTransaction(async (session) => {
        const previous = await repository.findEvent(eventKey(id), session);
        if (previous) return { ignored: true };
        const order = await repository.activeOrder({ _id: target.orderId }, session);
        const attempt = target.attemptId ? await repository.getAttempt(target.attemptId, session) : null;
        const wrongEnvironment = attempt?.gateway.environment && attempt.gateway.environment !== environment;
        const alreadyApplied = !wrongEnvironment && attempt?.status === "paid" && attempt.gateway.gateway_payment_id === id;
        let reason;
        if (!alreadyApplied) {
          if (!attempt || attempt.method !== "online") reason = "Missing local online payment attempt";
          else if (wrongEnvironment) reason = "Cashfree environment differs from the payment attempt";
          else if (!["created", "failed"].includes(attempt.status)) reason = "The payment attempt is already finalized";
          else if (!sameAmount(remote.payment_amount, attempt.amount) || !sameAmount(remote.order_amount, attempt.amount)
            || remote.payment_currency !== attempt.currency || remote.order_currency !== attempt.currency) {
            reason = "Captured amount or currency does not match the payment attempt";
          } else if (!isPayable(order) || !sameAmount(attempt.amount, order.pricing.payable_amount)) {
            reason = "Capture arrived after the order became ineligible for payment";
          } else if (order.payment_id && !order.payment_id.equals(attempt._id)) {
            reason = "Capture belongs to a replaced payment attempt";
          }
        }

        await repository.recordEvent({
          _id: eventKey(id), environment, provider_payment_id: id, merchant_order_id: merchantOrderId, order_id: target.orderId,
          ...(providerEventId ? { provider_event_id: providerEventId } : {}),
          ...(attempt ? { payment_id: attempt._id } : {}),
          ...(typeof remote.payment_amount === "number" ? { amount: remote.payment_amount } : {}),
          ...(typeof remote.payment_currency === "string" ? { currency: remote.payment_currency } : {}),
          outcome: reason ? "requires_review" : "applied",
          ...(reason ? { reason } : {}),
        }, session);
        if (reason) {
          if (!wrongEnvironment && order?.payment_status === "pending" && order.payment_id) {
            const current = order.payment_id.equals(attempt?._id) ? attempt : await repository.getAttempt(order.payment_id, session);
            if (current?.status === "created" && (!current.gateway.environment || current.gateway.environment === environment)) {
              current.failure_reason = "cashfree_capture_requires_review";
              await current.save({ session });
            }
          }
          return { ignored: true, reviewPaymentId: id };
        }
        if (alreadyApplied) return { ignored: true };

        const paidAt = new Date();
        attempt.status = "paid";
        attempt.paid_via = "cashfree";
        attempt.confirmed_via = fromWebhook ? "gateway_webhook" : "gateway_reconciliation";
        attempt.paid_at = paidAt;
        attempt.gateway.gateway_payment_id = id;
        if (typeof remote.payment_completion_time === "string") {
          const capturedAt = new Date(remote.payment_completion_time);
          if (Number.isFinite(capturedAt.getTime()) && capturedAt <= paidAt) attempt.gateway.captured_at = capturedAt;
        }
        attempt.gateway.environment ??= environment;
        if (fromWebhook) attempt.gateway.signature_verified = true;
        attempt.provider_event_ids.addToSet(providerEventId ?? id);
        await attempt.save({ session });
        order.payment_id = attempt._id;
        order.payment_status = "paid";
        order.paid_at = paidAt;
        await order.save({ session });
        return { ignored: false };
      });
    } catch (error) {
      if (error?.code === 11000 && await repository.findEvent(eventKey(id))) return { ignored: true };
      throw error;
    }
  }

  async function inspectPayments(attempt, merchantOrderId) {
    const payments = await client.getPayments(merchantOrderId);
    if (!Array.isArray(payments)) fail(502, "Payment provider returned an invalid response");
    for (const payment of payments) {
      if (payment.payment_status === "SUCCESS" && payment.is_captured === true) {
        await applyCapture({ orderId: attempt.order_id, attemptId: attempt._id }, merchantOrderId, payment);
      }
    }
    return { canReplace: payments.every((payment) => terminalUnpaid.has(payment.payment_status)) };
  }

  async function providerOrder(order, attempt) {
    const merchantOrderId = attempt.gateway.merchant_order_id;
    let remote = await client.getOrder(merchantOrderId);
    if (!remote && attempt.payment_link_expires_at > new Date()) {
      try {
        remote = await client.createOrder({
          orderId: merchantOrderId, amount: attempt.amount, currency: attempt.currency,
          customer: { id: order.customer_id, phone: order.customer_snapshot.phone, name: order.customer_snapshot.name },
          expiresAt: attempt.payment_link_expires_at, idempotencyKey: attempt.idempotency_key,
        });
      } catch (error) {
        if (error.statusCode !== 502) throw error;
        remote = await client.getOrder(merchantOrderId);
        if (!remote) throw error;
      }
    }
    if (remote && (remote.order_id !== merchantOrderId || !sameAmount(remote.order_amount, attempt.amount)
      || remote.order_currency !== attempt.currency)) fail(502, "Payment provider returned a mismatched order");
    return remote;
  }

  async function recordFailedAttempt(event, merchantOrderId, id, providerEventId) {
    const failedKey = `${environment}:failed:${id}`;
    if (await repository.findEvent(failedKey)) return { ignored: true };
    const target = await repository.merchantTarget(merchantOrderId);
    if (!target?.attemptId) return { ignored: true };
    const attempt = await repository.getAttempt(target.attemptId);
    if (attempt?.method !== "online" || (attempt.gateway.environment && attempt.gateway.environment !== environment)) return { ignored: true };
    if (!sameAmount(event.data.order.order_amount, attempt.amount) || event.data.order.order_currency !== attempt.currency) {
      fail(400, "Failed payment does not match the payment attempt");
    }
    try {
      await repository.recordEvent({
        _id: failedKey, environment, provider_payment_id: id, merchant_order_id: merchantOrderId,
        order_id: target.orderId, payment_id: attempt._id, amount: attempt.amount, currency: attempt.currency,
        ...(providerEventId ? { provider_event_id: providerEventId } : {}), outcome: "failed_attempt",
      });
      return { ignored: false };
    } catch (error) {
      if (error?.code === 11000 && await repository.findEvent(failedKey)) return { ignored: true };
      throw error;
    }
  }

  return {
    async createLink(customerId, orderId) {
      let current = await reserveAttempt(customerId, orderId);
      for (let renewal = 0; renewal < 2; renewal += 1) {
        const { order, attempt } = current;
        if (attempt.gateway.payment_session_id && attempt.payment_link_expires_at > new Date()) return linkResponse(attempt);
        const remote = await providerOrder(order, attempt);
        if (remote?.order_status === "ACTIVE") {
          const expiresAt = new Date(remote.order_expiry_time);
          const gatewayOrderId = providerId(remote.cf_order_id);
          if (!gatewayOrderId || typeof remote.payment_session_id !== "string" || !remote.payment_session_id || !(expiresAt > new Date())) {
            fail(502, "Payment provider returned an unusable checkout session");
          }
          const saved = await repository.saveSession(attempt._id, {
            "gateway.environment": environment,
            "gateway.gateway_order_id": gatewayOrderId,
            "gateway.payment_session_id": remote.payment_session_id,
            payment_link_expires_at: expiresAt,
          });
          if (!saved) fail(409, "Online payment has already changed");
          return linkResponse(saved);
        }
        if (remote) {
          const { canReplace } = await inspectPayments(attempt, attempt.gateway.merchant_order_id);
          if (!closedGatewayOrders.has(remote.order_status) || !canReplace) {
            fail(409, "The existing payment is being reconciled");
          }
        } else if (attempt.gateway.gateway_order_id) {
          fail(409, "The existing payment must be reconciled");
        }
        if (renewal === 0) current = await reserveAttempt(customerId, orderId, attempt._id);
      }
      fail(502, "Payment provider could not open a checkout session");
    },

    async reconcile(order) {
      if (!isPayable(order) || !order.payment_id) return;
      const attempt = await repository.getAttempt(order.payment_id);
      if (!attempt || attempt.method !== "online" || attempt.status !== "created" || attempt.failure_reason) return;
      if (attempt.gateway.environment && attempt.gateway.environment !== environment) return;
      const merchantOrderId = attempt.gateway.merchant_order_id ?? order.order_number;
      const remote = await client.getOrder(merchantOrderId);
      if (remote?.order_status === "PAID") await inspectPayments(attempt, merchantOrderId);
    },

    async webhook(payload, headers) {
      if (!client.verifySignature({ payload, signature: headers["x-webhook-signature"], timestamp: headers["x-webhook-timestamp"] })) {
        fail(401, "Invalid payment webhook signature");
      }
      let event;
      try {
        event = JSON.parse(payload.toString("utf8"));
      } catch {
        fail(400, "Invalid payment webhook payload");
      }
      const failed = event?.type === "PAYMENT_FAILED_WEBHOOK";
      if (!failed && event?.type !== "PAYMENT_SUCCESS_WEBHOOK") return applyEasySplitEvent?.(event) ?? { ignored: true };
      const merchantOrderId = event.data?.order?.order_id;
      const id = providerId(event.data?.payment?.cf_payment_id);
      if (typeof merchantOrderId !== "string" || !/^[A-Za-z0-9_-]{3,45}$/.test(merchantOrderId)
        || !id || event.data.payment.payment_status !== (failed ? "FAILED" : "SUCCESS")) fail(400, "Invalid payment webhook payload");
      const eventId = headers["x-idempotency-key"] ?? headers["x-idempotency-header"];
      const providerEventId = typeof eventId === "string" && eventId.length <= 255 ? eventId : undefined;
      if (failed) return recordFailedAttempt(event, merchantOrderId, id, providerEventId);
      if (await repository.findEvent(eventKey(id))) return { ignored: true };
      const target = await repository.merchantTarget(merchantOrderId);
      if (!target) return { ignored: true };
      const remote = await client.getPayment(merchantOrderId, id);
      if (providerId(remote?.cf_payment_id) !== id) fail(502, "Payment provider returned a mismatched payment");
      return applyCapture(target, merchantOrderId, remote, {
        fromWebhook: true,
        providerEventId,
      });
    },
  };
}
