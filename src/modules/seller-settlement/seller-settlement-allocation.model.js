import { Types } from "mongoose";
import { schemaFactory } from "../../shared/database/schema-factory.js";

export default schemaFactory("seller_settlement_allocation", {
  settlement_id: { type: Types.ObjectId, ref: "seller_settlement", required: true },
  provider_entity_id: { type: String, required: true },
  order_id: { type: Types.ObjectId, ref: "order", required: true },
  shop_order_id: { type: Types.ObjectId, required: true },
  seller_id: { type: Types.ObjectId, ref: "user", required: true },
  amount_paise: { type: Number, min: 1, required: true, validate: Number.isSafeInteger },
}, {}, (schema) => {
  schema.index({ settlement_id: 1, provider_entity_id: 1, shop_order_id: 1 }, { unique: true });
  schema.index({ order_id: 1, seller_id: 1, shop_order_id: 1 });
});
