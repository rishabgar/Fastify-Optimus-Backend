import { requireAdmin, requireCustomer, requireDeliveryPartner } from "../../shared/http/auth-guards.js";
import { createPaymentController } from "./payment.controller.js";
import { createRefundBody, refundHeaders } from "./payment-refund.schema.js";

const params = { type: "object", additionalProperties: false, required: ["order_id"], properties: { order_id: { type: "string", pattern: "^[0-9a-fA-F]{24}$" } } };
export default async function paymentRoutes(app, { service }) {
  const controller = createPaymentController(service);
  app.get("/orders/:order_id/status", { onRequest: requireCustomer, schema: { params } }, controller.status);
  app.post("/orders/:order_id/link", { onRequest: requireCustomer, schema: { params } }, controller.createLink);
  app.post("/orders/:order_id/cash-collection", { onRequest: requireDeliveryPartner, schema: { params } }, controller.confirmCash);
  if (service.createAdminRefund) {
    app.post("/admin/orders/:order_id/refunds", {
      onRequest: requireAdmin, bodyLimit: 64 * 1024,
      schema: { params, headers: refundHeaders, body: createRefundBody },
    }, controller.createAdminRefund);
    app.get("/admin/orders/:order_id/refunds/:refund_id", {
      onRequest: requireAdmin,
      schema: { params: { ...params, required: [...params.required, "refund_id"], properties: { ...params.properties, refund_id: params.properties.order_id } } },
    }, controller.getAdminRefund);
  }
  await app.register(async (webhook) => {
    webhook.removeContentTypeParser("application/json");
    webhook.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => done(null, body));
    webhook.post("/cashfree/webhook", { bodyLimit: 256 * 1024 }, controller.webhook);
  });
}
