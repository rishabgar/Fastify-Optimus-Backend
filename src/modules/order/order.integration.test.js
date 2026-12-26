import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import fastifyJwt from "@fastify/jwt";
import Fastify from "fastify";
import mongoose, { Types } from "mongoose";
import cartModel from "../cart/cart.model.js";
import couponModel from "../coupon/coupon.model.js";
import userCouponModel from "../coupon/user-coupon.model.js";
import { reserveInventory } from "../inventory/inventory.service.js";
import { createCashfreeClient } from "../payment/cashfree.client.js";
import paymentEventModel from "../payment/payment-event.model.js";
import paymentModel from "../payment/payment.model.js";
import paymentRefundModel from "../payment/payment-refund.model.js";
import paymentRoutes from "../payment/payment.routes.js";
import { createPaymentService } from "../payment/payment.service.js";
import { createPaymentRefundService } from "../payment/payment-refund.service.js";
import { createSellerFundingSnapshot } from "../payment/seller-funding.js";
import sellerProductModel from "../seller-product/seller-product.model.js";
import { sellerProductRepository } from "../seller-product/seller-product.repository.js";
import { createUpdateSellerProductService } from "../seller-product/update-seller-product.service.js";
import sellerObligationModel from "../seller-settlement/seller-obligation.model.js";
import { createSellerSettlementService } from "../seller-settlement/index.js";
import shopModel from "../shop/shop.model.js";
import { userModel } from "../user/user.model.js";
import orderModule from "./index.js";
import orderHistoryModel from "./order-history.model.js";
import orderModel from "./order.model.js";
import orderRoutes from "./order.routes.js";
import { createOrderService } from "./order.service.js";

const uri = process.env.ORDER_TEST_MONGODB_URI;
const coordinates = [77, 28];
const address = {
  recipient_name: "Customer",
  phone: "9999999999",
  address: "Delivery address",
  coordinates,
};
let nextPhone = 9000000000;

async function fixture(prices) {
  const customer = await userModel.create({
    first_name: "Customer",
    user_type: "customer",
    user_phone_no: String(nextPhone++),
  });
  const rider = await userModel.create({
    first_name: "Rider",
    user_type: "delivery_partner",
    delivery_partner_status: "available",
  });
  const products = [];
  for (const price of prices) {
    const sellerId = new Types.ObjectId();
    const shop = await shopModel.create({
      seller_id: sellerId,
      shop_name: "Shop",
      shop_address: "Shop address",
      shop_type_id: new Types.ObjectId(),
      seller_location: { coordinates },
      operating_hours: { open: "09:00", close: "19:00" },
    });
    products.push(
      await sellerProductModel.create({
        seller_id: sellerId,
        shop_id: shop._id,
        product_type: "individual",
        product_name: "Rice",
        brand_name: "Brand",
        product_category_id: new Types.ObjectId(),
        variants: [
          {
            label: "1 kg",
            quantity_value: 1,
            quantity_unit: "kg",
            normalized_value: 1000,
            normalized_unit: "g",
            seller_sku: String(shop._id),
            price,
            product_quantity: 2,
            available_quantity: 2,
          },
        ],
      }),
    );
  }
  const items = products.map((product) => ({
    seller_product_id: product._id,
    variant_id: product.variants[0]._id,
    shop_id: product.shop_id,
    quantity: 1,
  }));
  await cartModel.create({ user_id: customer._id, items });
  return { customer, rider, products };
}

async function stock(product) {
  const { product_quantity, available_quantity, reserved_quantity } = (
    await sellerProductModel.findById(product._id)
  ).variants[0];
  return [product_quantity, available_quantity, reserved_quantity];
}

async function packAndAssign(service, order, product, rider) {
  const shop = order.shop_orders.find((shopOrder) =>
    shopOrder.shop_id.equals(product.shop_id),
  );
  const params = {
    order_id: order.order_id,
    shop_order_id: shop.shop_order_id,
  };
  await service.sellerTransition(product.seller_id, params, "accepted");
  const packed = await service.sellerTransition(
    product.seller_id,
    params,
    "packed",
  );
  await service.acceptTask(rider._id, order.order_id);
  await service.verifyPickup(
    rider._id,
    params,
    packed.shop_orders[0].pickup_otp.code,
  );
}

test(
  "order flow on a MongoDB replica set",
  { skip: uri ? false : "Set ORDER_TEST_MONGODB_URI to a test replica set" },
  async (t) => {
    await mongoose.connect(uri, {
      dbName: `order_test_${new Types.ObjectId()}`,
    });
    t.after(async () => {
      try {
        await mongoose.connection.dropDatabase();
      } finally {
        await mongoose.disconnect();
      }
    });
    await Promise.all(
      Object.values(mongoose.models).map((model) => model.init()),
    );
    const service = createOrderService();

    await t.test(
      "order placement binds a key to its request through concurrent placement and archival",
      async () => {
        const {
          customer,
          products: [product],
        } = await fixture([150]);
        const key = "concurrent-placement";
        const attempts = [
          { address, payment_method: "cod" },
          { address, payment_method: "online" },
        ];
        const outcomes = await Promise.allSettled(
          attempts.map((input) => service.place(customer._id, input, key)),
        );
        const index = outcomes.findIndex(
          ({ status }) => status === "fulfilled",
        );
        assert.notEqual(index, -1);
        const order = outcomes[index].value;
        assert.equal(outcomes[1 - index].reason?.statusCode, 409);
        assert.deepEqual(await stock(product), [2, 1, 1]);
        assert.equal(
          await orderModel.countDocuments({ customer_id: customer._id }),
          1,
        );

        const reordered = {
          payment_method: attempts[index].payment_method,
          address: { ...address },
        };
        assert.ok(
          (await service.place(customer._id, reordered, key)).order_id.equals(
            order.order_id,
          ),
        );
        await service.cancel(customer._id, order.order_id, "Test cancellation");
        await assert.rejects(
          service.place(
            customer._id,
            { ...reordered, address: { ...address, address: "Other address" } },
            key,
          ),
          { statusCode: 409 },
        );
        assert.equal(
          (await service.place(customer._id, reordered, key)).status,
          "cancelled",
        );
        assert.deepEqual(await stock(product), [2, 2, 0]);

        await orderHistoryModel.updateOne(
          { _id: order.order_id },
          { $unset: { idempotency_fingerprint: 1 } },
        );
        await assert.rejects(
          service.place(customer._id, attempts[1 - index], key),
          { statusCode: 409 },
        );
        assert.ok(
          (await service.place(customer._id, reordered, key)).order_id.equals(
            order.order_id,
          ),
        );
      },
    );

    await t.test(
      "delivery records the COD obligation and archives the same shop order atomically",
      async () => {
        const {
          customer,
          rider,
          products: [product],
        } = await fixture([150]);
        const settlementService = createSellerSettlementService({
          environment: "development",
        });
        const trackedOrders = createOrderService({
          recordSellerDelivery: settlementService.recordDelivery,
        });
        const order = await trackedOrders.place(
          customer._id,
          { address, payment_method: "cod" },
          "cod-obligation",
        );
        await packAndAssign(trackedOrders, order, product, rider);
        const active = await orderModel.findById(order.order_id);
        await trackedOrders.verifyCustomerOtp(
          rider._id,
          order.order_id,
          active.delivery.customer_otp.code,
        );
        await createPaymentService().confirmCash(rider._id, order.order_id);
        const results = await Promise.allSettled([
          trackedOrders.completeDelivery(rider._id, order.order_id),
          trackedOrders.completeDelivery(rider._id, order.order_id),
        ]);
        assert.equal(
          results.filter(({ status }) => status === "fulfilled").length,
          1,
        );
        const archived = await orderHistoryModel.findById(order.order_id);
        const obligations = await sellerObligationModel.find({
          order_id: order.order_id,
        });
        assert.equal(obligations.length, 1);
        assert.ok(
          obligations[0].shop_order_id.equals(archived.shop_orders[0]._id),
        );
        assert.equal(
          obligations[0].amount_paise,
          Math.round(archived.shop_orders[0].seller_earning * 100),
        );
        assert.equal(obligations[0].funding_status, "pending_funding");
      },
    );

    await t.test(
      "an exceptional fee refund on an archived order remains idempotent",
      async () => {
        const {
          customer,
          rider,
          products: [product],
        } = await fixture([150]);
        const admin = await userModel.create({
          first_name: "Refund Admin",
          user_type: "admin",
        });
        const order = await service.place(
          customer._id,
          { address, payment_method: "online" },
          "archived-fee-refund",
        );
        await packAndAssign(service, order, product, rider);
        const active = await orderModel.findById(order.order_id);
        active.pricing.delivery_fee = 30;
        active.pricing.payable_amount = 180;
        const payment = await paymentModel.create({
          order_id: active._id,
          customer_id: customer._id,
          method: "online",
          status: "paid",
          paid_via: "cashfree",
          amount: 180,
          seller_funding: createSellerFundingSnapshot(active),
          gateway: {
            provider: "cashfree",
            environment: "development",
            merchant_order_id: "archived-refund-order",
            gateway_payment_id: "123456",
          },
        });
        active.payment_status = "paid";
        active.payment_id = payment._id;
        await active.save();
        await service.verifyCustomerOtp(
          rider._id,
          order.order_id,
          active.delivery.customer_otp.code,
        );
        await service.completeDelivery(rider._id, order.order_id);
        assert.equal(await orderModel.findById(order.order_id), null);
        assert.equal(
          (await orderHistoryModel.findById(order.order_id)).status,
          "delivered",
        );
        let submissions = 0;
        const refunds = createPaymentRefundService({
          allowedAdmins: [String(admin._id)],
          holdSplitForRefund: async () => [],
          client: {
            environment: "development",
            getRefund: async () => null,
            getOrderSplits: async () => null,
            getOrderRefunds: async () => [],
            createRefund: async (orderId, body) => {
              submissions += 1;
              return {
                ...body,
                order_id: orderId,
                cf_payment_id: "123456",
                cf_refund_id: "1234",
                refund_currency: "INR",
                refund_status: "SUCCESS",
              };
            },
          },
        });
        const input = {
          reason: "Customer care approved a delivery fee refund",
          items: [],
          delivery_fee_refund_paise: 500,
          delivery_fee_exception_reason: "Late delivery",
        };
        const key = "be3b6a23-8493-408d-a523-f331ce3576c1";
        const first = await refunds.createAdminRefund(
          String(admin._id),
          order.order_id,
          input,
          key,
        );
        const retry = await refunds.createAdminRefund(
          String(admin._id),
          order.order_id,
          { ...input, scope: "items", goodwill_paise: 0 },
          key,
        );
        await assert.rejects(
          refunds.createAdminRefund(
            String(admin._id),
            order.order_id,
            { ...input, delivery_fee_refund_paise: 1000 },
            key,
          ),
          { statusCode: 409 },
        );
        await assert.rejects(
          refunds.createAdminRefund(
            String(admin._id),
            order.order_id,
            { ...input, reason: "Changed approval reason" },
            key,
          ),
          { statusCode: 409 },
        );
        await paymentRefundModel.updateOne(
          { _id: first.refund_id },
          { $unset: { idempotency_fingerprint: 1 } },
        );
        await assert.rejects(
          refunds.createAdminRefund(
            String(admin._id),
            order.order_id,
            { ...input, delivery_fee_refund_paise: 1000 },
            key,
          ),
          { statusCode: 409 },
        );
        assert.ok(
          (
            await refunds.createAdminRefund(
              String(admin._id),
              order.order_id,
              input,
              key,
            )
          ).refund_id.equals(first.refund_id),
        );
        assert.equal(submissions, 1);
        assert.equal(String(first.refund_id), String(retry.refund_id));
        assert.equal(first.delivery_fee_refund_paise, 500);
        assert.equal(first.status, "success");
        assert.equal(
          (await paymentModel.findById(payment._id)).status,
          "partially_refunded",
        );
        assert.equal(
          (await orderHistoryModel.findById(order.order_id)).shop_orders[0]
            .seller_earning,
          active.shop_orders[0].seller_earning,
        );
      },
    );

    await t.test(
      "partial rejection protects the quoted amount and COD completes with accurate stock and OTP attempts",
      async () => {
        const {
          customer,
          rider,
          products: [kept, rejected],
        } = await fixture([600, 400]);
        const coupon = await couponModel.create({
          code: "ORDER800",
          type: "fixed",
          value: 800,
          min_order_value: 900,
        });
        const assignment = await userCouponModel.create({
          user_id: customer._id,
          coupon_id: coupon._id,
        });
        const order = await service.place(
          customer._id,
          { address, payment_method: "cod", coupon_id: coupon._id },
          "order-flow-1",
        );
        const params = (product) => ({
          order_id: order.order_id,
          shop_order_id: order.shop_orders.find((shop) =>
            shop.shop_id.equals(product.shop_id),
          ).shop_order_id,
        });
        assert.equal(
          (await userCouponModel.findById(assignment._id)).status,
          "reserved",
        );
        assert.deepEqual(await stock(kept), [2, 1, 1]);
        const packedParams = params(kept);
        await service.sellerTransition(
          kept.seller_id,
          packedParams,
          "accepted",
        );
        const packed = await service.sellerTransition(
          kept.seller_id,
          packedParams,
          "packed",
        );
        const pickupCode = packed.shop_orders[0].pickup_otp.code;
        const app = Fastify();
        await app.register(fastifyJwt, { secret: "test-secret" });
        await app.register(orderRoutes, { prefix: "/orders", service });
        try {
          const refresh = await app.inject({
            method: "PATCH",
            url: `/orders/${order.order_id}/shop-orders/${packedParams.shop_order_id}/pickup-otp/refresh`,
            headers: {
              authorization: `Bearer ${app.jwt.sign({ user_id: String(rider._id), role: "delivery_partner" })}`,
            },
          });
          assert.equal(refresh.statusCode, 403);
        } finally {
          await app.close();
        }
        const task = await service.acceptTask(rider._id, order.order_id);
        assert.ok(task.shop_orders.every((shop) => !shop.pickup_otp));
        const wrongPickup = pickupCode === "123456" ? "654321" : "123456";
        const attempts = await Promise.allSettled(
          Array.from({ length: 5 }, () =>
            service.verifyPickup(rider._id, packedParams, wrongPickup),
          ),
        );
        assert.deepEqual(
          attempts.map(({ reason }) => reason?.statusCode),
          [400, 400, 400, 400, 400],
        );
        await assert.rejects(
          service.verifyPickup(rider._id, packedParams, pickupCode),
          { statusCode: 409 },
        );
        const freshPickup = await service.refreshPickupOtp(
          kept.seller_id,
          packedParams,
        );
        await service.verifyPickup(
          rider._id,
          packedParams,
          freshPickup.pickup_otp.code,
        );
        await service.expireUnpickedOrders(new Date(), {
          signal: new AbortController().signal,
          onError: (error) => {
            throw error;
          },
        });
        assert.deepEqual(await stock(kept), [2, 1, 1]);
        await service.sellerTransition(
          rejected.seller_id,
          params(rejected),
          "rejected",
        );
        const detail = await service.customerDetail(
          customer._id,
          order.order_id,
        );
        assert.equal(detail.status, "out_for_delivery");
        assert.equal(detail.pricing.items_total_original, 1000);
        assert.equal(detail.pricing.items_total, 600);
        assert.equal(detail.pricing.coupon_discount, 0);
        assert.equal(detail.pricing.price_protection_discount, 400);
        assert.equal(
          detail.pricing.payable_amount,
          order.pricing.payable_amount,
        );
        assert.equal(
          (await userCouponModel.findById(assignment._id)).status,
          "assigned",
        );
        assert.deepEqual(await stock(rejected), [2, 2, 0]);
        await orderModel.updateOne(
          { _id: order.order_id },
          { $set: { "delivery.customer_otp.generated_at": new Date(0) } },
        );
        await assert.rejects(
          service.verifyCustomerOtp(
            rider._id,
            order.order_id,
            detail.customer_otp.code,
          ),
          { statusCode: 409 },
        );
        const freshCustomer = await service.refreshCustomerOtp(
          customer._id,
          order.order_id,
        );
        const wrongCustomer =
          freshCustomer.customer_otp.code === "123456" ? "654321" : "123456";
        await assert.rejects(
          service.verifyCustomerOtp(rider._id, order.order_id, wrongCustomer),
          { statusCode: 400 },
        );
        assert.equal(
          (await orderModel.findById(order.order_id)).delivery.customer_otp
            .attempts,
          1,
        );
        await service.verifyCustomerOtp(
          rider._id,
          order.order_id,
          freshCustomer.customer_otp.code,
        );
        const payment = await createPaymentService().confirmCash(
          rider._id,
          order.order_id,
        );
        assert.equal(payment.amount, detail.pricing.payable_amount);
        const failingService = createOrderService({
          rewardService: {
            async awardForOrder() {
              throw new Error("Reward write failed");
            },
          },
        });
        await assert.rejects(
          failingService.completeDelivery(rider._id, order.order_id),
          /Reward write failed/,
        );
        assert.deepEqual(await stock(kept), [2, 1, 1]);
        assert.equal(
          (await orderModel.findById(order.order_id)).status,
          "out_for_delivery",
        );
        await service.completeDelivery(rider._id, order.order_id);
        assert.deepEqual(await stock(kept), [1, 1, 0]);
        assert.equal(
          (await userModel.findById(customer._id)).reward_tokens,
          Math.floor(payment.amount),
        );
        assert.equal(
          (await service.customerDetail(customer._id, order.order_id)).status,
          "delivered",
        );
        await assert.rejects(
          service.completeDelivery(rider._id, order.order_id),
          { statusCode: 409 },
        );
        assert.deepEqual(await stock(kept), [1, 1, 0]);
      },
    );

    await t.test(
      "pickup expiry releases inventory once and frees the rider",
      async () => {
        const {
          customer,
          rider,
          products: [product],
        } = await fixture([100]);
        const order = await service.place(
          customer._id,
          { address, payment_method: "cod" },
          "order-expiry-1",
        );
        const params = {
          order_id: order.order_id,
          shop_order_id: order.shop_orders[0].shop_order_id,
        };
        await service.sellerTransition(product.seller_id, params, "accepted");
        await service.sellerTransition(product.seller_id, params, "packed");
        await service.acceptTask(rider._id, order.order_id);
        await orderModel.collection.updateOne(
          { _id: order.order_id },
          { $set: { createdAt: new Date(0) } },
        );
        const app = Fastify();
        const previous = process.env.ORDER_PICKUP_TIMEOUT_MINUTES;
        process.env.ORDER_PICKUP_TIMEOUT_MINUTES = "60";
        try {
          await app.register(orderModule, {
            jwtSecret: "test-secret",
            enablePickupExpiry: true,
          });
          await app.ready();
          const deadline = Date.now() + 5000;
          while (await orderModel.exists({ _id: order.order_id })) {
            assert.ok(
              Date.now() < deadline,
              "Expiry worker should archive the abandoned order",
            );
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        } finally {
          await app.close();
          if (previous === undefined)
            delete process.env.ORDER_PICKUP_TIMEOUT_MINUTES;
          else process.env.ORDER_PICKUP_TIMEOUT_MINUTES = previous;
        }
        const sweep = {
          signal: new AbortController().signal,
          onError: (error) => {
            throw error;
          },
        };
        await service.expireUnpickedOrders(new Date(), sweep);
        assert.equal(
          (await service.customerDetail(customer._id, order.order_id)).status,
          "cancelled",
        );
        assert.deepEqual(await stock(product), [2, 2, 0]);
        assert.equal(
          (await userModel.findById(rider._id)).delivery_partner_status,
          "available",
        );
      },
    );

    await t.test(
      "a seller stock edit cannot overwrite an intervening reservation",
      async () => {
        const {
          products: [product],
        } = await fixture([100]);
        const service = createUpdateSellerProductService({
          repository: {
            ...sellerProductRepository,
            async updateOwnedProduct(...args) {
              await reserveInventory({
                seller_product_id: product._id,
                variant_id: product.variants[0]._id,
                quantity: 1,
              });
              return sellerProductRepository.updateOwnedProduct(...args);
            },
          },
        });
        await assert.rejects(
          service.updateSellerProduct(
            {
              product_id: product._id,
              variants: [
                {
                  product_variant_id: String(product.variants[0]._id),
                  available_quantity: 2,
                },
              ],
            },
            product.seller_id,
          ),
          { statusCode: 409 },
        );
        assert.deepEqual(await stock(product), [2, 1, 1]);
      },
    );

    await t.test(
      "a zero-balance online order completes with OTP and no payment record",
      async () => {
        const previousFee = process.env.DELIVERY_FEE;
        process.env.DELIVERY_FEE = "0";
        try {
          const {
            customer,
            rider,
            products: [kept, rejected],
          } = await fixture([800, 200]);
          const coupon = await couponModel.create({
            code: "FREE800",
            type: "fixed",
            value: 800,
            min_order_value: 800,
          });
          await userCouponModel.create({
            user_id: customer._id,
            coupon_id: coupon._id,
          });
          const order = await service.place(
            customer._id,
            { address, payment_method: "online", coupon_id: coupon._id },
            "online-zero",
          );
          await service.sellerTransition(
            rejected.seller_id,
            {
              order_id: order.order_id,
              shop_order_id: order.shop_orders.find((shop) =>
                shop.shop_id.equals(rejected.shop_id),
              ).shop_order_id,
            },
            "rejected",
          );
          await packAndAssign(service, order, kept, rider);
          const detail = await service.customerDetail(
            customer._id,
            order.order_id,
          );
          assert.equal(detail.pricing.payable_amount, 0);
          assert.equal(detail.payment_status, "not_required");
          const payments = createPaymentService();
          await assert.rejects(
            payments.createOnlineLink(customer._id, order.order_id),
            { statusCode: 409 },
          );
          await service.verifyCustomerOtp(
            rider._id,
            order.order_id,
            detail.customer_otp.code,
          );
          await service.completeDelivery(rider._id, order.order_id);
          assert.equal(
            await paymentModel.countDocuments({ order_id: order.order_id }),
            0,
          );
          assert.equal(
            (await payments.status(customer._id, order.order_id))
              .payment_status,
            "not_required",
          );
          assert.equal(
            (await service.sellerEarnings(kept.seller_id)).items.length,
            1,
          );
        } finally {
          if (previousFee === undefined) delete process.env.DELIVERY_FEE;
          else process.env.DELIVERY_FEE = previousFee;
        }
      },
    );

    await t.test(
      "Cashfree resumes sessions, waits for pending captures and applies a signed capture once",
      async () => {
        const {
          customer,
          rider,
          products: [product],
        } = await fixture([100]);
        const order = await service.place(
          customer._id,
          { address, payment_method: "online" },
          "online-payment",
        );
        await packAndAssign(service, order, product, rider);
        const detail = await service.customerDetail(
          customer._id,
          order.order_id,
        );
        await service.verifyCustomerOtp(
          rider._id,
          order.order_id,
          detail.customer_otp.code,
        );

        const orders = new Map();
        const captures = new Map();
        const keys = new Map();
        const secret = "test-cashfree-webhook";
        const cashfreeClient = createCashfreeClient({
          environment: "development",
          env: {
            CASHFREE_DEVELOPMENT_CLIENT_ID: "test",
            CASHFREE_DEVELOPMENT_CLIENT_SECRET: secret,
          },
          fetcher: async (url, request) => {
            const [, , , merchant, collection, id] = new URL(
              url,
            ).pathname.split("/");
            if (request.method === "POST") {
              const body = JSON.parse(request.body);
              const previousKey = keys.get(body.order_id);
              if (previousKey)
                assert.equal(previousKey, request.headers["x-idempotency-key"]);
              keys.set(body.order_id, request.headers["x-idempotency-key"]);
              if (!orders.has(body.order_id)) {
                orders.set(body.order_id, {
                  ...body,
                  cf_order_id: String(100 + orders.size),
                  payment_session_id: `session-${orders.size}`,
                  order_status: "ACTIVE",
                });
              }
              return Response.json(orders.get(body.order_id));
            }
            const found =
              collection === "payments"
                ? id
                  ? captures.get(id)
                  : [...captures.values()].filter(
                      (payment) => payment.order_id === merchant,
                    )
                : orders.get(merchant);
            return found
              ? Response.json(found)
              : new Response(null, { status: 404 });
          },
        });
        const payments = createPaymentService({ cashfreeClient });
        await assert.rejects(payments.confirmCash(rider._id, order.order_id), {
          statusCode: 409,
        });
        const links = await Promise.all([
          payments.createOnlineLink(customer._id, order.order_id),
          payments.createOnlineLink(customer._id, order.order_id),
        ]);
        assert.equal(links[0].payment_session_id, links[1].payment_session_id);
        assert.equal(links[0].cashfree_mode, "sandbox");
        assert.equal(orders.size, 1);
        assert.equal(
          (await payments.createOnlineLink(customer._id, order.order_id))
            .payment_session_id,
          links[0].payment_session_id,
        );

        const old = orders.get(order.order_number);
        old.order_status = "EXPIRED";
        captures.set("1000", {
          order_id: old.order_id,
          payment_status: "PENDING",
        });
        await paymentModel.updateOne(
          { _id: links[0].payment_id },
          { $set: { payment_link_expires_at: new Date(0) } },
        );
        await assert.rejects(
          payments.createOnlineLink(customer._id, order.order_id),
          { statusCode: 409 },
        );
        captures.delete("1000");
        const renewed = await payments.createOnlineLink(
          customer._id,
          order.order_id,
        );
        assert.notEqual(
          renewed.payment_session_id,
          links[0].payment_session_id,
        );
        const merchant = [...orders.values()].find(
          (candidate) =>
            candidate.payment_session_id === renewed.payment_session_id,
        );
        merchant.order_status = "PAID";
        const capture = {
          cf_payment_id: "2000",
          order_id: merchant.order_id,
          payment_status: "SUCCESS",
          is_captured: true,
          order_amount: merchant.order_amount,
          payment_amount: merchant.order_amount,
          order_currency: "INR",
          payment_currency: "INR",
        };
        captures.set("2000", capture);
        const app = Fastify();
        try {
          await app.register(paymentRoutes, {
            prefix: "/payments",
            service: payments,
          });
          const webhook = (id) => {
            const raw = `{ "type": "PAYMENT_SUCCESS_WEBHOOK", "data": {"order":{"order_id":"${merchant.order_id}"},"payment":{"cf_payment_id":"${id}","payment_status":"SUCCESS","payment_amount":100.00}} }`;
            const timestamp = String(Date.now());
            const signature = createHmac("sha256", secret)
              .update(timestamp)
              .update(raw)
              .digest("base64");
            return app.inject({
              method: "POST",
              url: "/payments/cashfree/webhook",
              payload: raw,
              headers: {
                "content-type": "application/json",
                "x-webhook-timestamp": timestamp,
                "x-webhook-signature": signature,
              },
            });
          };
          const deliveries = await Promise.all([
            webhook("2000"),
            webhook("2000"),
          ]);
          assert.deepEqual(
            deliveries.map((response) => response.statusCode),
            [200, 200],
          );
          assert.deepEqual(
            deliveries.map((response) => response.json().data.ignored).sort(),
            [false, true],
          );
          assert.equal(
            (await paymentEventModel.findById("development:2000")).outcome,
            "applied",
          );
          await service.completeDelivery(rider._id, order.order_id);
          assert.equal(
            (await payments.status(customer._id, order.order_id)).paid_via,
            "cashfree",
          );

          captures.set("2001", { ...capture, cf_payment_id: "2001" });
          assert.equal((await webhook("2001")).statusCode, 200);
          assert.equal(
            (await paymentEventModel.findById("development:2001")).outcome,
            "requires_review",
          );
          assert.equal(
            await paymentModel.countDocuments({
              order_id: order.order_id,
              status: "paid",
            }),
            1,
          );

          const second = await fixture([150]);
          const secondOrder = await service.place(
            second.customer._id,
            { address, payment_method: "online" },
            "online-reconciliation",
          );
          await packAndAssign(
            service,
            secondOrder,
            second.products[0],
            second.rider,
          );
          const secondLink = await payments.createOnlineLink(
            second.customer._id,
            secondOrder.order_id,
          );
          const secondMerchant = orders.get(secondOrder.order_number);
          secondMerchant.order_status = "PAID";
          captures.set("3000", {
            ...capture,
            cf_payment_id: "3000",
            order_id: secondMerchant.order_id,
            payment_amount: secondMerchant.order_amount,
            order_amount: secondMerchant.order_amount,
          });
          assert.equal(
            (await payments.status(second.customer._id, secondOrder.order_id))
              .payment_status,
            "paid",
          );
          assert.equal(
            (await paymentModel.findById(secondLink.payment_id)).confirmed_via,
            "gateway_reconciliation",
          );

          const third = await fixture([175]);
          const thirdOrder = await service.place(
            third.customer._id,
            { address, payment_method: "online" },
            "online-mismatch",
          );
          await packAndAssign(
            service,
            thirdOrder,
            third.products[0],
            third.rider,
          );
          await payments.createOnlineLink(
            third.customer._id,
            thirdOrder.order_id,
          );
          const thirdMerchant = orders.get(thirdOrder.order_number);
          thirdMerchant.order_status = "PAID";
          captures.set("4000", {
            ...capture,
            cf_payment_id: "4000",
            order_id: thirdMerchant.order_id,
            order_amount: thirdMerchant.order_amount,
            payment_amount: thirdMerchant.order_amount + 1,
          });
          assert.equal(
            (await payments.status(third.customer._id, thirdOrder.order_id))
              .payment_status,
            "pending",
          );
          assert.equal(
            (await paymentEventModel.findById("development:4000")).outcome,
            "requires_review",
          );
          await assert.rejects(
            payments.createOnlineLink(third.customer._id, thirdOrder.order_id),
            { statusCode: 409 },
          );
        } finally {
          await app.close();
        }
      },
    );
  },
);
