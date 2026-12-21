import { requireSeller } from "../../shared/http/auth-guards.js";
import { createSellerPaymentAccountController } from "./seller-payment-account.controller.js";
import { documentBodyLimit, documentSchema, registrationSchema, updateHeaders, updateSchema } from "./seller-payment-account.schema.js";

export default async function sellerPaymentAccountRoutes(app, { service }) {
  const controller = createSellerPaymentAccountController(service);
  const route = { onRequest: requireSeller, bodyLimit: 16 * 1024 };
  app.get("/", route, controller.get);
  app.post("/", { ...route, schema: { body: registrationSchema } }, controller.register);
  app.patch("/", { ...route, schema: { body: updateSchema, headers: updateHeaders } }, controller.update);
  app.post("/documents", {
    ...route, bodyLimit: documentBodyLimit, schema: { body: documentSchema, headers: updateHeaders },
  }, controller.uploadDocument);
}
