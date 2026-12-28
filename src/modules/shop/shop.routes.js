import {
  requireAuthenticated,
  requireSeller,
} from "../../shared/http/auth-guards.js";
import { createShopController } from "./shop.controller.js";
import {
  nearbyShopListSchema,
  shopDetailQuerySchema,
  shopParamsSchema,
  updateShopSchema,
} from "./shop.schema.js";

export default async function shopRoutes(app, { service }) {
  const controller = createShopController(service);
  const sellerOnly = { onRequest: requireSeller };

  app.patch(
    "/:shop_id",
    {
      ...sellerOnly,
      schema: { params: shopParamsSchema, body: updateShopSchema },
    },
    controller.update,
  );
  app.get(
    "/nearby",
    { schema: { querystring: nearbyShopListSchema } },
    controller.listNearby,
  );
  app.get(
    "/:shop_id",
    {
      async onRequest(request, reply) {
        // Preserve the 404 for the retired shop list URL.
        if (request.params.shop_id === "shops") return reply.callNotFound();
      },
      schema: { params: shopParamsSchema },
    },
    controller.getCustomerDetail,
  );
  app.get(
    "/",
    {
      onRequest: requireAuthenticated,
      schema: { querystring: shopDetailQuerySchema },
    },
    controller.getDetails,
  );
}
