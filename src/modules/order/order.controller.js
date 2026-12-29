import { success } from "../../shared/http/response.js";

export function createOrderController(service) {
  return {
    place: async (request, reply) => success(reply, { statusCode: 201, message: "Order placed successfully", data: await service.place(request.user.user_id, request.body, request.headers["idempotency-key"]) }),
    preview: async (request, reply) => success(reply, { data: await service.preview(request.user.user_id) }),
    listMine: async (request, reply) => success(reply, { data: await service.listCustomer(request.user.user_id, request.query) }),
    listHistory: async (request, reply) => success(reply, { data: await service.listHistory(request.user.user_id, request.query) }),
    async detail(request, reply) {
      const { role, user_id } = request.user;
      const { order_id } = request.params;
      const data = role === "seller"
        ? await service.sellerDetail(user_id, order_id)
        : await service.customerDetail(user_id, order_id);
      return success(reply, { data });
    },
    cancel: async (request, reply) => success(reply, { data: await service.cancel(request.user.user_id, request.params.order_id, request.body.reason) }),
    listSeller: async (request, reply) => success(reply, { data: await service.listSeller(request.user.user_id, request.query) }),
    sellerSummary: async (request, reply) => success(reply, { data: await service.sellerSummary(request.user.user_id) }),
    sellerAccept: async (request, reply) => success(reply, { data: await service.sellerTransition(request.user.user_id, request.params, "accepted") }),
    sellerPack: async (request, reply) => success(reply, { data: await service.sellerTransition(request.user.user_id, request.params, "packed") }),
    refreshPickupOtp: async (request, reply) => success(reply, { data: await service.refreshPickupOtp(request.user.user_id, request.params) }),
    refreshCustomerOtp: async (request, reply) => success(reply, { data: await service.refreshCustomerOtp(request.user.user_id, request.params.order_id) }),
    sellerReject: async (request, reply) => success(reply, { data: await service.sellerTransition(request.user.user_id, request.params, "rejected", request.body.reason) }),
    availableTasks: async (request, reply) => success(reply, { data: await service.availableTasks(request.query) }),
    myTasks: async (request, reply) => success(reply, { data: await service.myTasks(request.user.user_id, request.query) }),
    deliveryEarningsByDate: async (request, reply) => success(reply, { data: await service.deliveryEarningsByDate(request.user.user_id, request.query) }),
    acceptTask: async (request, reply) => success(reply, { data: await service.acceptTask(request.user.user_id, request.params.order_id) }),
    setDeliveryEarning: async (request, reply) => success(reply, { data: await service.setDeliveryEarning(request.params.order_id, request.body.earning_amount) }),
    verifyPickup: async (request, reply) => success(reply, { data: await service.verifyPickup(request.user.user_id, request.params, request.body.otp) }),
    verifyCustomerOtp: async (request, reply) => success(reply, { data: await service.verifyCustomerOtp(request.user.user_id, request.params.order_id, request.body.otp) }),
    completeDelivery: async (request, reply) => success(reply, { data: await service.completeDelivery(request.user.user_id, request.params.order_id) }),
  };
}
