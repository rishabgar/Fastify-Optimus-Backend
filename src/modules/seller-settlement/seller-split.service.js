import { randomUUID } from "node:crypto";
import { sellerSplitRepository } from "./seller-split.repository.js";

function matchesProviderSplit(remote, job, shares) {
  if (!remote) return false;
  return remote.settlement?.order_id === job.merchant_order_id
    && String(remote.settlement.cf_payment_id) === job.gateway_payment_id
    && remote.vendors.length === shares.length
    && shares.every((share) => remote.vendors.some((vendor) => vendor.vendor_id === share.cashfree_vendor_id
      && vendor.settlement_amount === share.amount_paise / 100));
}

export function createSellerSplitService({ client, activeVendorForSeller, windowMinutes, repository = sellerSplitRepository }) {
  async function split(job) {
    if (job.shares.length > 5) return "vendor_limit_exceeded";
    let shares = job.shares;
    if (shares.some((share) => !share.cashfree_vendor_id)) {
      shares = await Promise.all(shares.map(async (share) => ({
        ...share, cashfree_vendor_id: await activeVendorForSeller(share.seller_id),
      })));
      if (shares.some((share) => !share.cashfree_vendor_id)) return "vendor_activation_pending";
      if (!await repository.pinShares(job, shares)) return "lease_lost";
    }
    const orderId = job.merchant_order_id;
    const remote = await client.getOrderSplits(orderId);
    if (remote && !Array.isArray(remote.vendors)) throw new Error("Invalid Cashfree split details");
    if (remote?.vendors.length) return matchesProviderSplit(remote, job, shares) ? "submitted" : "provider_split_mismatch";
    if (job.expires_at <= new Date()) return "split_window_expired";
    const [refunds, disputes] = await Promise.all([client.getOrderRefunds(orderId), client.getOrderDisputes(orderId)]);
    if (!Array.isArray(refunds) || !Array.isArray(disputes)) throw new Error("Invalid Cashfree refund or dispute details");
    if (refunds.length || disputes.length) return "refund_or_dispute_requires_review";
    if (job.expires_at <= new Date()) return "split_window_expired";
    if (!await repository.pinShares(job, shares)) return "lease_lost";
    const result = await client.splitAfterPayment(orderId, shares.map((share) => ({
      vendor_id: share.cashfree_vendor_id, amount: share.amount_paise / 100,
    })), job.idempotency_key);
    if (result?.status !== "OK") throw new Error("Cashfree did not confirm the split request");
    return "submitted";
  }

  return {
    async queue(order, payment, session) {
      if (!payment?.seller_funding || payment.status !== "paid" || payment.paid_via !== "cashfree" || !payment.gateway.captured_at
        || payment.gateway.environment !== client.environment || !payment.gateway.merchant_order_id
        || !payment.gateway.gateway_payment_id) return;
      const shares = payment.seller_funding.sellers.filter((seller) => seller.customer_funded_paise > 0)
        .map((seller) => ({ seller_id: seller.seller_id, amount_paise: seller.customer_funded_paise }));
      if (!shares.length) return;
      await repository.create({
        _id: payment._id, order_id: order._id, environment: client.environment,
        merchant_order_id: payment.gateway.merchant_order_id, gateway_payment_id: payment.gateway.gateway_payment_id,
        idempotency_key: randomUUID(), shares,
        next_attempt_at: new Date(Math.max(order.delivery.delivered_at.getTime(), payment.gateway.captured_at.getTime() + 120_000)),
        expires_at: new Date(payment.gateway.captured_at.getTime() + windowMinutes * 60_000),
      }, session);
    },

    async runNext(onError) {
      const job = await repository.claim(client.environment, new Date());
      if (!job) return false;
      let outcome;
      try {
        outcome = await split(job);
      } catch (error) {
        onError(error, job._id);
        outcome = "provider_check_failed";
      }
      const now = new Date();
      if (outcome === "submitted") await repository.finish(job, { status: "submitted", submitted_at: now });
      else if (outcome === "lease_lost") return false;
      else if (["provider_check_failed", "vendor_activation_pending"].includes(outcome) && job.attempt_count < 8 && now < job.expires_at) {
        await repository.finish(job, { next_attempt_at: new Date(Math.min(job.expires_at.getTime(), now.getTime() + 2 ** job.attempt_count * 30_000)) });
      } else await repository.finish(job, { status: "requires_review", review_reason: outcome });
      return true;
    },
  };
}
