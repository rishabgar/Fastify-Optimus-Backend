import { Types } from "mongoose";
import { schemaFactory } from "../../shared/database/schema-factory.js";

export default schemaFactory("seller_settlement", {
  seller_id: { type: Types.ObjectId, ref: "user", required: true },
  environment: { type: String, enum: ["development", "production"], required: true },
  cashfree_vendor_id: { type: String, required: true },
  cashfree_settlement_id: { type: String, required: true },
  status: { type: String, enum: ["INITIATED", "SUCCESS", "FAILED", "REVERSED"], required: true },
  event_at: { type: Date, required: true },
  initiated_at: Date,
  settled_at: Date,
  gross_paise: Number,
  adjustment_paise: Number,
  charges_paise: Number,
  tax_paise: Number,
  net_paise: Number,
  utr: String,
  recon_at: Date,
  recon_cursor: String,
  recon_lease: String,
  recon_attempts: Number,
  reconciled_at: Date,
  reconciliation_issue: String,
}, {}, (schema) => {
  schema.index({ environment: 1, cashfree_vendor_id: 1, cashfree_settlement_id: 1 }, { unique: true });
  schema.index({ seller_id: 1, environment: 1, event_at: -1, _id: -1 });
  schema.index({ environment: 1, status: 1, recon_at: 1 });
});
