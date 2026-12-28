import { success } from "../../shared/http/response.js";

export function createProductCategoryController(service) {
  return {
    async create(request, reply) {
      const category = await service.create(request.body, request.user.user_id);
      return success(reply, {
        statusCode: 200,
        message: "Product category created successfully",
        data: category,
      });
    },

    async update(request, reply) {
      const category = await service.update(
        request.params.product_category_id,
        request.body,
        request.user.user_id,
      );
      return success(reply, {
        message: "Product category updated successfully",
        data: category,
      });
    },

    async remove(request, reply) {
      const category = await service.remove(
        request.params.product_category_id,
        request.user.user_id,
      );
      return success(reply, {
        message: "Product category deleted successfully",
        data: category,
      });
    },

    async listByScope(request, reply) {
      const categories = await service.listByScope(
        request.query,
        request.user?.role === "seller" ? request.user.user_id : undefined,
      );
      return success(reply, {
        message: "Product categories fetched successfully",
        data: categories,
      });
    },
  };
}
