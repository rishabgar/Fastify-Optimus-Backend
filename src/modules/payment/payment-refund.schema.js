const objectId = { type: "string", pattern: "^[0-9a-f]{24}$" };

export const refundHeaders = {
  type: "object", required: ["idempotency-key"],
  properties: { "idempotency-key": { type: "string", format: "uuid" } },
};

export const createRefundBody = {
  type: "object", additionalProperties: false, required: ["reason"],
  properties: {
    reason: { type: "string", minLength: 3, maxLength: 500, pattern: "\\S" },
    scope: { type: "string", enum: ["items", "entire_order_cancelled", "delivery_failed"], default: "items" },
    delivery_fee_refund_paise: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    delivery_fee_exception_reason: { type: "string", minLength: 3, maxLength: 500, pattern: "\\S" },
    stock_recovered: { type: "boolean" },
    goodwill_paise: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    items: {
      type: "array", maxItems: 500, default: [],
      items: {
        type: "object", additionalProperties: false, required: ["shop_order_id", "item_id", "quantity"],
        properties: { shop_order_id: objectId, item_id: objectId, quantity: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
      },
    },
  },
  if: { required: ["scope"], properties: { scope: { enum: ["entire_order_cancelled", "delivery_failed"] } } },
  then: { properties: { items: { type: "array", maxItems: 0 }, delivery_fee_refund_paise: false, delivery_fee_exception_reason: false } },
  else: { properties: { stock_recovered: false } },
};
