import { Schema, Types } from "mongoose";
import { schemaFactory } from "../../shared/database/schema-factory.js";

const shareSchema = new Schema({
  seller_id: { type: Types.ObjectId, ref: "user", required: true },
  amount_paise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  cashfree_vendor_id: String,
}, { _id: false });

export default schemaFactory("seller_split", {
  _id: { type: Types.ObjectId, ref: "payment", required: true },
  order_id: { type: Types.ObjectId, ref: "order", required: true },
  environment: { type: String, enum: ["development", "production"], required: true },
  merchant_order_id: { type: String, required: true },
  gateway_payment_id: { type: String, required: true },
  idempotency_key: { type: String, required: true },
  shares: { type: [shareSchema], required: true },
  status: { type: String, enum: ["pending", "submitted", "requires_review"], default: "pending" },
  next_attempt_at: { type: Date, required: true },
  expires_at: { type: Date, required: true },
  attempt_count: { type: Number, min: 0, default: 0 },
  lease_id: String,
  lease_until: Date,
  submitted_at: Date,
  review_reason: String,
  reconciliation_revision: Number,
}, {}, (schema) => {
  schema.index({ environment: 1, status: 1, next_attempt_at: 1 });
  schema.index({ environment: 1, merchant_order_id: 1 }, { unique: true });
});
