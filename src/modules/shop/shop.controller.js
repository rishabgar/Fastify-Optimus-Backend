import { success } from "../../shared/http/response.js";

export function createShopController(service) {
  return {
    async update(request, reply) {
      await service.update(
        request.params.shop_id,
        request.user.user_id,
        request.body,
      );
      return success(reply, {
        message: "Shop updated successfully",
        data: {},
      });
    },

    async listNearby(request, reply) {
      const shops = await service.listNearby(request.query);
      return success(reply, {
        message: "Nearby shops fetched successfully",
        data: shops,
      });
    },

    async getCustomerDetail(request, reply) {
      const shop = await service.getCustomerDetail(request.params.shop_id);
      return success(reply, {
        message: "Shop fetched successfully",
        data: shop,
      });
    },

    async getDetails(request, reply) {
      const shops = await service.getDetails(request.query, request.user);
      return success(reply, {
        message: "Shop details fetched successfully",
        data: shops,
      });
    },
  };
}
