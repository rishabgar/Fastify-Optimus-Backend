import { success } from "../../shared/http/response.js";

export function createUserController(service) {
  return {
    async updateProfile(request, reply) {
      await service.updateProfile(request.user.user_id, request.body);
      return success(reply, { message: "User updated successfully", data: {} });
    },

    async getProfile(request, reply) {
      const user = await service.getProfile(request.user.user_id);
      return success(reply, { data: user });
    },

    async softDelete(request, reply) {
      const user = await service.softDelete(request.user.user_id);
      return success(reply, {
        message: "User deleted successfully",
        data: user,
      });
    },
  };
}
