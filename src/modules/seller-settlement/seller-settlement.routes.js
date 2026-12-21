import { requireSeller } from "../../shared/http/auth-guards.js";
import { createSellerSettlementController } from "./seller-settlement.controller.js";

const route = {
  onRequest: requireSeller,
  schema: {
    querystring: {
      type: "object", additionalProperties: false,
      properties: {
        page: { type: "integer", minimum: 1, maximum: 10000, default: 1 },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
    },
  },
};

export default async function sellerSettlementRoutes(app, { service }) {
  const controller = createSellerSettlementController(service);
  app.get("/settlements", route, controller.listSettlements);
  app.get("/settlement-obligations", route, controller.listObligations);
}
