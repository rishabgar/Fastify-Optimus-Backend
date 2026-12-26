import fastifyJwt from "@fastify/jwt";
import sellerPaymentAccountRoutes from "./seller-payment-account.routes.js";
import { createSellerPaymentAccountService } from "./seller-payment-account.service.js";

export { createSellerPaymentAccountService } from "./seller-payment-account.service.js";

export default async function sellerPaymentAccountModule(app, options) {
  if (!options.jwtSecret) throw new Error("JWT_SECRET is required");
  await app.register(fastifyJwt, { secret: options.jwtSecret });
  const service = options.service ?? createSellerPaymentAccountService(options);
  await app.register(sellerPaymentAccountRoutes, { service });
}
