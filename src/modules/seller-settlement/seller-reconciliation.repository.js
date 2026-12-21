import { randomUUID } from "node:crypto";
import settlementModel from "./seller-settlement.model.js";
import allocationModel from "./seller-settlement-allocation.model.js";
import obligationModel from "./seller-obligation.model.js";
import splitModel from "./seller-split.model.js";

export const sellerReconciliationRepository = {
  claim(environment) {
    const now = new Date();
    return settlementModel.findOneAndUpdate({ environment, status: "SUCCESS", recon_at: { $lte: now } }, {
      $set: { recon_at: new Date(now.getTime() + 5 * 60_000), recon_lease: randomUUID() },
      $inc: { recon_attempts: 1 },
    }, { sort: { recon_at: 1 }, returnDocument: "after" }).lean();
  },

  lock(settlement, session) {
    return settlementModel.updateOne({ _id: settlement._id, status: "SUCCESS", recon_lease: settlement.recon_lease },
      { $set: { recon_at: new Date(Date.now() + 5 * 60_000) } }, { session });
  },

  lockSubmittedSplit(settlement, merchantOrderId, cashfreePaymentId, session) {
    return splitModel.findOneAndUpdate({
      environment: settlement.environment, merchant_order_id: merchantOrderId, gateway_payment_id: cashfreePaymentId,
      status: "submitted", "shares.cashfree_vendor_id": settlement.cashfree_vendor_id,
    }, { $inc: { reconciliation_revision: 1 } }, { session, returnDocument: "after" }).lean();
  },

  existingAllocation(settlementId, entityId, session) {
    return allocationModel.exists({ settlement_id: settlementId, provider_entity_id: entityId }).session(session);
  },

  obligationsForSeller(orderId, sellerId, session) {
    return obligationModel.find({ order_id: orderId, seller_id: sellerId }).sort({ shop_order_id: 1 }).session(session).lean();
  },

  settledAmounts(orderId, sellerId, session) {
    return allocationModel.aggregate([
      { $match: { order_id: orderId, seller_id: sellerId } },
      { $lookup: {
        from: settlementModel.collection.name, localField: "settlement_id", foreignField: "_id",
        pipeline: [{ $match: { status: "SUCCESS" } }], as: "confirmed",
      } },
      { $match: { "confirmed.0": { $exists: true } } },
      { $group: { _id: "$shop_order_id", amount: { $sum: "$amount_paise" } } },
    ]).session(session);
  },

  async writeAllocations(allocations, session) {
    await allocationModel.insertMany(allocations, { session });
  },

  finish(settlement, fields, unset, session) {
    return settlementModel.updateOne({ _id: settlement._id, status: "SUCCESS", recon_lease: settlement.recon_lease },
      { $set: fields, $unset: { recon_lease: 1, ...unset } }, { session });
  },
};
