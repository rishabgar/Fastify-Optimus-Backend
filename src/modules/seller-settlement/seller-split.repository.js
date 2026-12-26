import { randomUUID } from "node:crypto";
import sellerSplitModel from "./seller-split.model.js";
import { HttpError } from "../../shared/http/http-error.js";

export const sellerSplitRepository = {
  async create(job, session) {
    await sellerSplitModel.create([job], { session });
  },

  claim(environment, now) {
    return sellerSplitModel.findOneAndUpdate({
      environment, status: "pending", next_attempt_at: { $lte: now },
      $or: [{ lease_until: { $exists: false } }, { lease_until: { $lte: now } }],
    }, {
      $inc: { attempt_count: 1 },
      $set: { lease_id: randomUUID(), lease_until: new Date(now.getTime() + 5 * 60_000) },
    }, { sort: { next_attempt_at: 1 }, returnDocument: "after" }).lean();
  },

  async pinShares(job, shares) {
    const update = await sellerSplitModel.updateOne({ _id: job._id, lease_id: job.lease_id }, { $set: { shares } });
    return update.matchedCount === 1;
  },

  async finish(job, fields) {
    await sellerSplitModel.updateOne({ _id: job._id, lease_id: job.lease_id }, {
      $set: fields, $unset: { lease_id: 1, lease_until: 1 },
    });
  },
};

export async function holdSplitForRefund(paymentId, session) {
  const job = await sellerSplitModel.findById(paymentId).session(session).lean();
  if (!job || job.review_reason === "refund_pending") return [];
  if (job.status === "submitted") return job.shares;
  if (job.status === "pending" && !job.lease_id && job.shares.every((share) => !share.cashfree_vendor_id)) {
    await sellerSplitModel.updateOne({ _id: paymentId, status: "pending" }, {
      $set: { status: "requires_review", review_reason: "refund_pending" },
    }, { session });
    return [];
  }
  throw new HttpError(409, "Reconcile the pending seller split before initiating a refund");
}
