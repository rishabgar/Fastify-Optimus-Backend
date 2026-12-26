import { Schema, Types } from "mongoose";
import { schemaFactory } from "../../shared/database/schema-factory.js";

const money = {
  type: Number,
  min: 0,
  required: true,
  validate: Number.isSafeInteger,
};
const itemSchema = new Schema(
  {
    item_id: { type: Types.ObjectId, required: true },
    shop_order_id: { type: Types.ObjectId, required: true },
    seller_id: { type: Types.ObjectId, ref: "user", required: true },
    quantity: {
      type: Number,
      min: 1,
      required: true,
      validate: Number.isSafeInteger,
    },
    customer_refund_paise: money,
    seller_reversal_paise: money,
    platform_reversal_paise: money,
  },
  { _id: false },
);
const splitSchema = new Schema(
  {
    vendor_id: { type: String, required: true },
    amount: { type: Number, min: 0.01, required: true },
  },
  { _id: false },
);

export default schemaFactory(
  "payment_refund",
  {
    order_id: { type: Types.ObjectId, ref: "order", required: true },
    payment_id: { type: Types.ObjectId, ref: "payment", required: true },
    admin_id: { type: Types.ObjectId, ref: "user", required: true },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    idempotency_key: { type: String, required: true },
    idempotency_fingerprint: String,
    environment: {
      type: String,
      enum: ["development", "production"],
      required: true,
    },
    merchant_order_id: { type: String, required: true },
    cashfree_payment_id: { type: String, required: true },
    cashfree_refund_id: String,
    amount_paise: money,
    goodwill_paise: money,
    delivery_fee_refund_paise: money,
    scope: {
      type: String,
      enum: ["items", "entire_order_cancelled", "delivery_failed"],
      required: true,
    },
    delivery_fee_exception_reason: { type: String, trim: true, maxlength: 500 },
    stock_recovered: Boolean,
    items: { type: [itemSchema], default: [] },
    provider_splits: { type: [splitSchema], default: [] },
    had_provider_split: { type: Boolean, required: true },
    status: {
      type: String,
      enum: ["prepared", "pending", "success", "failed"],
      required: true,
    },
    processed_at: Date,
  },
  {},
  (schema) => {
    schema.index({ order_id: 1, idempotency_key: 1 }, { unique: true });
    schema.index({ payment_id: 1, status: 1 });
  },
);
