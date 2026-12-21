import { Types } from "mongoose";
import { schemaFactory } from "../../shared/database/schema-factory.js";

export default schemaFactory("seller_obligation", {
  order_id: { type: Types.ObjectId, ref: "order", required: true },
  shop_order_id: { type: Types.ObjectId, required: true },
  seller_id: { type: Types.ObjectId, ref: "user", required: true },
  amount_paise: { type: Number, min: 0, required: true, validate: Number.isSafeInteger },
  customer_funded_paise: { type: Number, min: 0, validate: Number.isSafeInteger },
  platform_funded_paise: { type: Number, min: 0, validate: Number.isSafeInteger },
  source: { type: String, enum: ["online", "cod", "zero_payable"], required: true },
  funding_status: { type: String, enum: ["pending_allocation", "pending_funding", "allocated"], required: true },
  delivered_at: { type: Date, required: true },
}, {}, (schema) => {
  schema.index({ order_id: 1, shop_order_id: 1 }, { unique: true });
  schema.index({ seller_id: 1, delivered_at: -1, _id: -1 });
});
