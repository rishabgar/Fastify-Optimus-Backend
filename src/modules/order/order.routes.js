import { requireAdmin, requireAuthenticated, requireCustomer, requireDeliveryPartner, requireSeller } from "../../shared/http/auth-guards.js";
import { HttpError } from "../../shared/http/http-error.js";
import { createOrderController } from "./order.controller.js";
import { cancelSchema, deliveryEarningSchema, deliveryEarningsByDateQuerySchema, idParamsSchema, idempotencyHeadersSchema, otpSchema, paginationQuerySchema, placeOrderSchema, rejectSchema, sellerOrdersQuerySchema, shopOrderParamsSchema } from "./order.schema.js";

async function requireOrderViewer(request) {
  await requireAuthenticated(request);
  if (!["customer", "seller"].includes(request.user.role)) {
    throw new HttpError(403, "Customer or seller access is required");
  }
}

export default async function orderRoutes(app, { service }) {
  const controller = createOrderController(service);
  app.post("/", { onRequest: requireCustomer, schema: { body: placeOrderSchema, headers: idempotencyHeadersSchema } }, controller.place);
  app.get("/checkout-preview", { onRequest: requireCustomer }, controller.preview);
  app.get("/mine", { onRequest: requireCustomer, schema: { querystring: paginationQuerySchema } }, controller.listMine);
  app.get("/history", { onRequest: requireCustomer, schema: { querystring: paginationQuerySchema } }, controller.listHistory);
  app.get("/:order_id", { onRequest: requireOrderViewer, schema: { params: idParamsSchema } }, controller.detail);
  app.patch("/:order_id/cancel", { onRequest: requireCustomer, schema: { params: idParamsSchema, body: cancelSchema } }, controller.cancel);
  app.get("/seller", { onRequest: requireSeller, schema: { querystring: sellerOrdersQuerySchema } }, controller.listSeller);
  app.get("/seller/summary", { onRequest: requireSeller }, controller.sellerSummary);
  app.patch("/:order_id/shop-orders/:shop_order_id/accept", { onRequest: requireSeller, schema: { params: shopOrderParamsSchema } }, controller.sellerAccept);
  app.patch("/:order_id/shop-orders/:shop_order_id/pack", { onRequest: requireSeller, schema: { params: shopOrderParamsSchema } }, controller.sellerPack);
  app.patch("/:order_id/shop-orders/:shop_order_id/pickup-otp/refresh", { onRequest: requireSeller, schema: { params: shopOrderParamsSchema } }, controller.refreshPickupOtp);
  app.patch("/:order_id/shop-orders/:shop_order_id/reject", { onRequest: requireSeller, schema: { params: shopOrderParamsSchema, body: rejectSchema } }, controller.sellerReject);
  app.get("/delivery/tasks", { onRequest: requireDeliveryPartner, schema: { querystring: paginationQuerySchema } }, controller.availableTasks);
  app.get("/delivery/my-tasks", { onRequest: requireDeliveryPartner, schema: { querystring: paginationQuerySchema } }, controller.myTasks);
  app.get("/delivery/earnings-by-date", { onRequest: requireDeliveryPartner, schema: { querystring: deliveryEarningsByDateQuerySchema } }, controller.deliveryEarningsByDate);
  app.patch("/:order_id/delivery/earning", { onRequest: requireAdmin, schema: { params: idParamsSchema, body: deliveryEarningSchema } }, controller.setDeliveryEarning);
  app.patch("/:order_id/delivery/accept", { onRequest: requireDeliveryPartner, schema: { params: idParamsSchema } }, controller.acceptTask);
  app.patch("/:order_id/shop-orders/:shop_order_id/pickup", { onRequest: requireDeliveryPartner, schema: { params: shopOrderParamsSchema, body: otpSchema } }, controller.verifyPickup);
  app.patch("/:order_id/delivery/customer-otp", { onRequest: requireDeliveryPartner, schema: { params: idParamsSchema, body: otpSchema } }, controller.verifyCustomerOtp);
  app.patch("/:order_id/delivery/customer-otp/refresh", { onRequest: requireCustomer, schema: { params: idParamsSchema } }, controller.refreshCustomerOtp);
  app.patch("/:order_id/delivery/complete", { onRequest: requireDeliveryPartner, schema: { params: idParamsSchema } }, controller.completeDelivery);
}
