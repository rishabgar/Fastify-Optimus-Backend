import { success } from "../../shared/http/response.js";

export function createSellerPaymentAccountController(service) {
  return {
    register: async (request, reply) => success(reply.header("cache-control", "no-store"), { data: await service.register(request.user.user_id, request.body) }),
    get: async (request, reply) => success(reply.header("cache-control", "no-store"), { data: await service.get(request.user.user_id) }),
    update: async (request, reply) => success(reply.header("cache-control", "no-store"), {
      data: await service.update(request.user.user_id, request.body, request.headers["idempotency-key"]),
    }),
    uploadDocument: async (request, reply) => success(reply.header("cache-control", "no-store"), {
      data: await service.uploadDocument(request.user.user_id, request.body, request.headers["idempotency-key"]),
    }),
  };
}
