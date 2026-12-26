import { userModel } from "../user/index.js";
import accountModel from "./seller-payment-account.model.js";

export const sellerPaymentAccountRepository = {
  findSeller(sellerId) {
    return userModel.findOne({ _id: sellerId, user_type: "seller", is_deleted: false })
      .select("user_phone_no user_email").lean();
  },

  findAccount(sellerId, environment) {
    return accountModel.findOne({ seller_id: sellerId, environment }).lean();
  },

  findByVendor(vendorId, environment) {
    return accountModel.findOne({ cashfree_vendor_id: vendorId, environment }).select("seller_id").lean();
  },

  async recordStatus(vendorId, environment, status, eventAt) {
    const result = await accountModel.updateOne({
      cashfree_vendor_id: vendorId,
      environment,
      $or: [{ status_event_at: { $exists: false } }, { status_event_at: { $lt: eventAt } }],
    }, { $set: { status, status_event_at: eventAt } });
    return result.modifiedCount === 1;
  },

  async reserveAccount(sellerId, environment, vendorId, registrationKey) {
    const filter = { seller_id: sellerId, environment };
    try {
      return await accountModel.findOneAndUpdate(filter, {
        $setOnInsert: { cashfree_vendor_id: vendorId, registration_key: registrationKey },
      }, { upsert: true, returnDocument: "after" }).lean();
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const account = await accountModel.findOne(filter).lean();
      if (!account) throw error;
      return account;
    }
  },
};
