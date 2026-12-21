import { success } from "../../shared/http/response.js";

export function createPaymentController(service) {
  return {
    status: async (request, reply) => success(reply.header("cache-control", "no-store"), { data: await service.status(request.user.user_id, request.params.order_id) }),
    createLink: async (request, reply) => success(reply.header("cache-control", "no-store"), { message: "Payment link created", data: await service.createOnlineLink(request.user.user_id, request.params.order_id) }),
    confirmCash: async (request, reply) => success(reply, { message: "Payment collected", data: await service.confirmCash(request.user.user_id, request.params.order_id) }),
    createAdminRefund: async (request, reply) => success(reply.header("cache-control", "no-store"), {
      data: await service.createAdminRefund(request.user.user_id, request.params.order_id, request.body, request.headers["idempotency-key"]),
    }),
    getAdminRefund: async (request, reply) => success(reply.header("cache-control", "no-store"), {
      data: await service.getAdminRefund(request.user.user_id, request.params.order_id, request.params.refund_id),
    }),
    webhook: async (request, reply) => {
      const result = await service.handleCashfreeWebhook(request.body, request.headers);
      if (result.reviewPaymentId) request.log.error({ cashfreePaymentId: result.reviewPaymentId }, "Cashfree capture requires reconciliation");
      return success(reply, { message: "Webhook processed", data: { ignored: result.ignored } });
    },
  };
}
