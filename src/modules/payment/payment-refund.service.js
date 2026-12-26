import { HttpError } from "../../shared/http/http-error.js";
import {
  assertIdempotentReplay,
  requestFingerprint,
} from "../../shared/http/idempotency.js";
import { runInTransaction } from "../../shared/database/transaction.js";
import { calculateRefund } from "./payment-refund.logic.js";
import { paymentRefundRepository as refunds } from "./payment-refund.repository.js";
import { paymentRepository as payments } from "./payment.repository.js";

const successful = "SUCCESS";
const failedStatuses = new Set(["CANCELLED", "REJECTED"]);
const pendingStatuses = new Set(["PENDING", "PENDING_APPROVAL", "ONHOLD"]);
const refundReference = (id) => `okr${id}`;

function response(record) {
  return {
    refund_id: record._id,
    order_id: record.order_id,
    status: record.status,
    amount_paise: record.amount_paise,
    delivery_fee_refund_paise: record.delivery_fee_refund_paise,
    ...(record.cashfree_refund_id
      ? { cashfree_refund_id: record.cashfree_refund_id }
      : {}),
  };
}

function refundSplits(items, shares) {
  const bySeller = new Map(
    shares.map((share) => [String(share.seller_id), share.cashfree_vendor_id]),
  );
  const amounts = new Map();
  for (const item of items) {
    const amount = item.seller_reversal_paise - item.platform_reversal_paise;
    if (!amount) continue;
    const vendorId = bySeller.get(String(item.seller_id));
    if (!vendorId)
      throw new HttpError(409, "Seller refund allocation requires review");
    amounts.set(vendorId, (amounts.get(vendorId) ?? 0) + amount);
  }
  return [...amounts].map(([vendor_id, paise]) => ({
    vendor_id,
    amount: paise / 100,
  }));
}

export function createPaymentRefundService({
  client,
  holdSplitForRefund,
  allowedAdmins,
  finalizeRefundCancellation,
}) {
  const { environment } = client;
  const adminIds = new Set(allowedAdmins);

  async function verifyAdmin(adminId) {
    if (!adminIds.has(adminId) || !(await refunds.adminExists(adminId)))
      throw new HttpError(403, "Refund access is required");
  }

  async function storeResult(record, remote) {
    if (
      remote?.refund_id !== refundReference(record._id) ||
      remote.order_id !== record.merchant_order_id ||
      String(remote.cf_payment_id) !== record.cashfree_payment_id ||
      remote.refund_currency !== "INR" ||
      remote.refund_amount !== record.amount_paise / 100 ||
      !/^\d+$/.test(String(remote.cf_refund_id))
    ) {
      throw new HttpError(
        502,
        "Cashfree returned a refund that does not match the approved refund",
      );
    }
    const providerStatus = remote.refund_status;
    if (
      providerStatus !== successful &&
      !failedStatuses.has(providerStatus) &&
      !pendingStatuses.has(providerStatus)
    ) {
      throw new HttpError(502, "Cashfree returned an unknown refund status");
    }
    if (providerStatus === successful && record.provider_splits.length) {
      const shares = remote.refund_splits;
      if (
        !Array.isArray(shares) ||
        shares.length !== record.provider_splits.length ||
        !record.provider_splits.every(({ vendor_id, amount }) =>
          shares.some(
            (share) =>
              (share.vendor_id ?? share.merchantVendorId) === vendor_id &&
              share.amount === amount,
          ),
        )
      ) {
        throw new HttpError(
          502,
          "Cashfree refund allocations do not match the approved refund",
        );
      }
    }
    const status =
      providerStatus === successful
        ? "success"
        : failedStatuses.has(providerStatus)
          ? "failed"
          : "pending";
    return runInTransaction(async (session) => {
      const updated = await refunds.updateStatus(
        record._id,
        {
          status,
          cashfree_refund_id: String(remote.cf_refund_id),
          ...(status !== "pending" ? { processed_at: new Date() } : {}),
        },
        session,
      );
      if (!updated)
        return refunds.findForOrder(
          record.order_id,
          record._id,
          environment,
          session,
        );
      if (status === "pending") return updated;
      let fullRefund = false;
      if (status === "success") {
        const payment = await refunds.lockPayment(record.payment_id, session);
        if (!payment)
          throw new HttpError(409, "Refund payment must be reconciled");
        const total = await refunds.successTotal(record.payment_id, session);
        fullRefund = total === Math.round(payment.amount * 100);
        payment.status = fullRefund ? "refunded" : "partially_refunded";
        await payment.save({ session });
      }
      await refunds.releaseDelivery(record.order_id, fullRefund, session);
      if (
        fullRefund &&
        record.scope !== "items" &&
        finalizeRefundCancellation
      ) {
        await finalizeRefundCancellation(
          {
            orderId: record.order_id,
            adminId: record.admin_id,
            reason: record.reason,
            stockRecovered: record.stock_recovered,
          },
          session,
        );
      }
      return updated;
    });
  }

  async function submit(record) {
    if (record.status !== "prepared") return record;
    const orderId = record.merchant_order_id;
    const id = refundReference(record._id);
    let remote = await client.getRefund(orderId, id);
    if (!remote) {
      const [splits, prior] = await Promise.all([
        client.getOrderSplits(orderId),
        client.getOrderRefunds(orderId),
      ]);
      if ((splits && !Array.isArray(splits.vendors)) || !Array.isArray(prior))
        throw new HttpError(502, "Cashfree refund information is unavailable");
      if (
        Boolean(splits?.vendors.length) !== record.had_provider_split ||
        (record.had_provider_split &&
          (String(splits?.settlement?.cf_payment_id) !==
            record.cashfree_payment_id ||
            splits.settlement.order_id !== orderId ||
            !record.provider_splits.every((share) =>
              splits.vendors.some((row) => row.vendor_id === share.vendor_id),
            )))
      ) {
        throw new HttpError(
          409,
          "Reconcile the Cashfree seller split before refund submission",
        );
      }
      const payment = await payments.getAttempt(record.payment_id);
      let alreadyRefunded = 0;
      for (const refund of prior) {
        if (
          String(refund.cf_payment_id) !== record.cashfree_payment_id ||
          failedStatuses.has(refund.refund_status)
        )
          continue;
        if (
          typeof refund.refund_amount !== "number" ||
          refund.refund_amount < 0 ||
          !Number.isFinite(refund.refund_amount)
        ) {
          throw new HttpError(
            502,
            "Cashfree returned an invalid refunded amount",
          );
        }
        alreadyRefunded += Math.round(refund.refund_amount * 100);
      }
      if (
        !payment ||
        alreadyRefunded + record.amount_paise > Math.round(payment.amount * 100)
      ) {
        throw new HttpError(
          409,
          "Refund exceeds the remaining Cashfree payment balance",
        );
      }
      try {
        remote = await client.createRefund(
          orderId,
          {
            refund_id: id,
            refund_amount: record.amount_paise / 100,
            ...(record.provider_splits.length
              ? {
                  refund_splits: record.provider_splits.map(
                    ({ vendor_id, amount }) => ({ vendor_id, amount }),
                  ),
                }
              : {}),
          },
          record.idempotency_key,
        );
      } catch (error) {
        if (error.statusCode !== 502) throw error;
        remote = await client.getRefund(orderId, id);
        if (!remote) throw error;
      }
    }
    return storeResult(record, remote);
  }

  return {
    async getAdminRefund(adminId, orderId, refundId) {
      await verifyAdmin(adminId);
      const record = await refunds.findForOrder(orderId, refundId, environment);
      if (!record) throw new HttpError(404, "Refund not found");
      if (["success", "failed"].includes(record.status))
        return response(record);
      const remote = await client.getRefund(
        record.merchant_order_id,
        refundReference(record._id),
      );
      return response(remote ? await storeResult(record, remote) : record);
    },

    async createAdminRefund(adminId, orderId, input, key) {
      await verifyAdmin(adminId);
      const scope = input.scope ?? "items";
      const goodwill = input.goodwill_paise ?? 0;
      const fingerprint = requestFingerprint({
        ...input,
        scope,
        items: input.items ?? [],
        goodwill_paise: goodwill,
      });
      const record = await runInTransaction(async (session) => {
        const existing = await refunds.findByKey(orderId, key, session);
        if (existing) {
          assertIdempotentReplay(
            existing.idempotency_fingerprint
              ? existing.idempotency_fingerprint === fingerprint
              : existing.scope === scope &&
                  existing.goodwill_paise === goodwill &&
                  (scope !== "items" ||
                    existing.delivery_fee_refund_paise ===
                      (input.delivery_fee_refund_paise ?? 0)),
          );
          return existing;
        }
        const order =
          (await payments.activeOrder({ _id: orderId }, session)) ??
          (await payments.archivedOrder({ _id: orderId }, session));
        if (!order) throw new HttpError(404, "Order not found");
        if (!order.payment_id || order.payment_method !== "online")
          throw new HttpError(409, "Order has no refundable Cashfree payment");
        const payment = await refunds.lockPayment(order.payment_id, session);
        if (
          !payment?.seller_funding ||
          payment.paid_via !== "cashfree" ||
          payment.gateway.environment !== environment ||
          !payment.gateway.merchant_order_id ||
          !payment.gateway.gateway_payment_id ||
          payment.refunds.length
        ) {
          throw new HttpError(
            409,
            "Cashfree payment has no reconciled refund allocation",
          );
        }
        const prior = await refunds.priorRefunds(payment._id, session);
        if (
          prior.some(
            ({ status }) => status === "prepared" || status === "pending",
          )
        )
          throw new HttpError(
            409,
            "An approved refund is still being processed",
          );
        const plan = calculateRefund(
          payment.seller_funding,
          input,
          prior,
          order,
        );
        const shares = await holdSplitForRefund(payment._id, session);
        const splits = shares.length ? refundSplits(plan.items, shares) : [];
        if (shares.length && !splits.length)
          throw new HttpError(
            409,
            "Platform-only refund after a split requires payment reconciliation",
          );
        await refunds.holdDelivery(orderId, session);
        return refunds.create(
          {
            ...plan,
            order_id: orderId,
            payment_id: payment._id,
            admin_id: adminId,
            reason: input.reason,
            ...(typeof input.stock_recovered === "boolean"
              ? { stock_recovered: input.stock_recovered }
              : {}),
            idempotency_key: key,
            idempotency_fingerprint: fingerprint,
            environment,
            status: "prepared",
            provider_splits: splits,
            had_provider_split: Boolean(shares.length),
            merchant_order_id: payment.gateway.merchant_order_id,
            cashfree_payment_id: payment.gateway.gateway_payment_id,
          },
          session,
        );
      });
      if (record.environment !== environment)
        throw new HttpError(
          409,
          "Refund belongs to another Cashfree environment",
        );
      return response(await submit(record));
    },

    async applyProviderEvent(event) {
      if (event?.type !== "REFUND_STATUS_WEBHOOK") return { ignored: true };
      const detail = event.data?.refund;
      if (
        typeof detail?.refund_id !== "string" ||
        !/^okr[0-9a-f]{24}$/.test(detail.refund_id) ||
        typeof detail.order_id !== "string"
      )
        return { ignored: true };
      const record = await refunds.findById(
        detail.refund_id.slice(3),
        detail.order_id,
        environment,
      );
      if (!record || ["success", "failed"].includes(record.status))
        return { ignored: true };
      const remote = await client.getRefund(
        record.merchant_order_id,
        detail.refund_id,
      );
      if (!remote)
        throw new HttpError(502, "Cashfree refund confirmation is unavailable");
      await storeResult(record, remote);
      return { ignored: false };
    },
  };
}
