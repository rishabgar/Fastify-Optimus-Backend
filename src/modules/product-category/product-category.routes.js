import { optionalAuthenticated, requireAdmin } from "../../shared/http/auth-guards.js";
import { createProductCategoryController } from "./product-category.controller.js";
import {
  categoryScopeQuerySchema,
  createCategorySchema,
  productCategoryParamsSchema,
  updateCategorySchema,
} from "./product-category.schema.js";

export default async function productCategoryRoutes(app, { service }) {
  const controller = createProductCategoryController(service);
  const adminOnly = { onRequest: requireAdmin };

  app.post(
    "/create",
    {
      ...adminOnly,
      schema: { body: createCategorySchema },
    },
    controller.create,
  );

  app.patch(
    "/update/:product_category_id",
    {
      ...adminOnly,
      schema: {
        params: productCategoryParamsSchema,
        body: updateCategorySchema,
      },
    },
    controller.update,
  );

  app.delete(
    "/delete/:product_category_id",
    {
      ...adminOnly,
      schema: { params: productCategoryParamsSchema },
    },
    controller.remove,
  );

  app.get(
    "/",
    {
      onRequest: optionalAuthenticated,
      schema: { querystring: categoryScopeQuerySchema },
    },
    controller.listByScope,
  );
}
