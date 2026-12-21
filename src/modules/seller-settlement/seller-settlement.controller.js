import { success } from "../../shared/http/response.js";

export function createSellerSettlementController(service) {
  return {
    listSettlements: async (request, reply) => {
      const items = await service.listSettlements(request.user.user_id, request.query);
      return success(reply.header("cache-control", "no-store"), { data: { items } });
    },
    listObligations: async (request, reply) => {
      const items = await service.listObligations(request.user.user_id, request.query);
      return success(reply.header("cache-control", "no-store"), { data: { items } });
    },
  };
}
