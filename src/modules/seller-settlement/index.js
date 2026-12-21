import fastifyJwt from "@fastify/jwt";
import sellerSettlementRoutes from "./seller-settlement.routes.js";
import { registerSellerSettlementWorker } from "./seller-settlement.worker.js";

export { createSellerSettlementService } from "./seller-settlement.service.js";
export { createSellerSplitService } from "./seller-split.service.js";
export { createSellerReconciliationService } from "./seller-reconciliation.service.js";
export { holdSplitForRefund } from "./seller-split.repository.js";

export default async function sellerSettlementModule(app, { jwtSecret, service, workers }) {
  if (!jwtSecret) throw new Error("JWT_SECRET is required");
  await app.register(fastifyJwt, { secret: jwtSecret });
  await app.register(sellerSettlementRoutes, { service });
  if (workers.length) registerSellerSettlementWorker(app, workers);
}
