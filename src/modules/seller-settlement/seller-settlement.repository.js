import { Types } from "mongoose";
import obligationModel from "./seller-obligation.model.js";
import settlementModel from "./seller-settlement.model.js";
import allocationModel from "./seller-settlement-allocation.model.js";

export const sellerSettlementRepository = {
  async recordObligations(obligations, session) {
    if (obligations.length) await obligationModel.insertMany(obligations, { session });
  },

  listObligations(sellerId, skip, limit) {
    return obligationModel.aggregate([
      { $match: { seller_id: new Types.ObjectId(sellerId) } },
      { $sort: { delivered_at: -1, _id: -1 } }, { $skip: skip }, { $limit: limit },
      { $lookup: {
        from: allocationModel.collection.name, localField: "order_id", foreignField: "order_id",
        let: { shop: "$shop_order_id", seller: "$seller_id" },
        pipeline: [
          { $match: { $expr: { $and: [{ $eq: ["$shop_order_id", "$$shop"] }, { $eq: ["$seller_id", "$$seller"] }] } } },
          { $lookup: {
            from: settlementModel.collection.name, localField: "settlement_id", foreignField: "_id", as: "batch",
          } },
          { $unwind: "$batch" },
          { $group: {
            _id: null,
            settled: { $sum: { $cond: [{ $eq: ["$batch.status", "SUCCESS"] }, "$amount_paise", 0] } },
            reversed: { $sum: { $cond: [{ $eq: ["$batch.status", "REVERSED"] }, "$amount_paise", 0] } },
          } },
        ], as: "transfers",
      } },
      { $project: {
        _id: 0, order_id: 1, shop_order_id: 1, amount_paise: 1, customer_funded_paise: 1, platform_funded_paise: 1,
        source: 1, funding_status: 1, delivered_at: 1,
        settled_paise: { $ifNull: [{ $first: "$transfers.settled" }, 0] },
        reversed_paise: { $ifNull: [{ $first: "$transfers.reversed" }, 0] },
      } },
    ]);
  },

  listSettlements(sellerId, environment, skip, limit) {
    return settlementModel.find({ seller_id: sellerId, environment }).sort({ event_at: -1, _id: -1 })
      .skip(skip).limit(limit).select("-_id cashfree_settlement_id status initiated_at settled_at gross_paise adjustment_paise charges_paise tax_paise net_paise utr").lean();
  },

  async storeSettlement(event) {
    const { environment, cashfree_vendor_id, cashfree_settlement_id, ...fields } = event;
    const identity = { environment, cashfree_vendor_id, cashfree_settlement_id };
    const allowedPrevious = {
      INITIATED: [],
      FAILED: ["INITIATED"],
      SUCCESS: ["INITIATED", "FAILED"],
      REVERSED: ["INITIATED", "FAILED", "SUCCESS"],
    };
    const transition = { ...identity, status: { $in: allowedPrevious[fields.status] }, event_at: { $lte: fields.event_at } };
    const unset = Object.fromEntries(["settled_at", "net_paise"].filter((field) => fields[field] === undefined).map((field) => [field, 1]));
    const update = Object.keys(unset).length ? { $set: fields, $unset: unset } : { $set: fields };
    try {
      await settlementModel.create(event);
      return true;
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
    const result = await settlementModel.updateOne(transition, update);
    return result.modifiedCount === 1;
  },
};
