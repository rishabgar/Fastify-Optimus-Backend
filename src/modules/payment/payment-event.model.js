import { Types } from "mongoose";
import { schemaFactory } from "../../shared/database/schema-factory.js";

export default schemaFactory("payment_event", {
  _id: { type: String, required: true },
  environment: { type: String, enum: ["development", "production"], required: true },
  provider_payment_id: { type: String, required: true },
  provider_event_id: String,
  merchant_order_id: { type: String, required: true },
  order_id: { type: Types.ObjectId, ref: "order" },
  payment_id: { type: Types.ObjectId, ref: "payment" },
  amount: Number,
  currency: String,
  outcome: { type: String, enum: ["applied", "requires_review", "failed_attempt"], required: true },
  reason: String,
}, {}, (schema) => {
  schema.index({ outcome: 1, createdAt: 1 }, { name: "payment_event_review_idx" });
});
