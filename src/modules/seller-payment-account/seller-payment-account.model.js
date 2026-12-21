import { Types } from "mongoose";
import { schemaFactory } from "../../shared/database/schema-factory.js";

export default schemaFactory("seller_payment_account", {
  seller_id: { type: Types.ObjectId, ref: "user", required: true, immutable: true },
  environment: { type: String, enum: ["development", "production"], required: true, immutable: true },
  cashfree_vendor_id: { type: String, required: true, immutable: true },
  registration_key: { type: String, required: true, immutable: true },
  status: String,
  status_event_at: Date,
}, {}, (schema) => {
  schema.index({ seller_id: 1, environment: 1 }, { unique: true });
  schema.index({ cashfree_vendor_id: 1 }, { unique: true });
});
