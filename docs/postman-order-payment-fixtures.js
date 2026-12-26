import { randomBytes } from "node:crypto";
import Fastify from "fastify";
import fastifyJwt from "@fastify/jwt";
import mongoose, { Types } from "mongoose";
import { buildApp } from "../app.js";
import cartModel from "../src/modules/cart/cart.model.js";
import { createCashfreeClient } from "../src/modules/payment/cashfree.client.js";
import { InvalidFirebaseIdTokenError } from "../src/shared/firebase/id-token-verifier.js";
import { createUploadService } from "../src/modules/upload/upload.service.js";
import sellerProductModel from "../src/modules/seller-product/seller-product.model.js";
import shopModel from "../src/modules/shop/shop.model.js";
import { userModel } from "../src/modules/user/user.model.js";

function simulatedCashfree(secret) {
  const orders = new Map();
  const refunds = new Map();
  const vendors = new Map();
  const splits = new Map();
  const reconPages = new Map();
  let splitSubmissions = 0;
  const paymentId = "81002";
  const missing = () => new Response(null, { status: 404 });
  const client = createCashfreeClient({
    environment: "development",
    env: { CASHFREE_DEVELOPMENT_CLIENT_ID: "postman-fixture", CASHFREE_DEVELOPMENT_CLIENT_SECRET: secret },
    async fetcher(url, request) {
      const [prefix, resource, orderId, action, id] = new URL(url).pathname.split("/").filter(Boolean);
      if (prefix === "pg" && resource === "recon" && orderId === "vendor") {
        const settlementId = String(JSON.parse(request.body).filters.settlement_id);
        return Response.json({ data: reconPages.get(settlementId) ?? [] });
      }
      if (prefix === "pg" && resource === "easy-split") {
        if (orderId === "orders") {
          if (id === "split" && request.method === "POST") {
            const body = JSON.parse(request.body);
            splitSubmissions++;
            splits.set(action, {
              settlement: { order_id: action, cf_payment_id: "82012" },
              vendors: body.split.map(({ vendor_id, amount }) => ({ vendor_id, settlement_amount: amount })),
            });
            return Response.json({ status: "OK" });
          }
          return splits.has(action) ? Response.json(splits.get(action)) : missing();
        }
        if (orderId === "vendor-docs" && vendors.has(action)) {
          return Response.json({ vendor_id: action, doc_type: request.body.get("doc_type"), status: "PENDING" });
        }
        if (orderId !== "vendors") return missing();
        if (request.method === "POST") {
          const body = JSON.parse(request.body);
          const vendor = { ...body, schedule_option: { schedule_id: body.schedule_option } };
          vendors.set(body.vendor_id, vendor);
          return Response.json(vendor);
        }
        const vendor = vendors.get(action);
        if (!vendor) return missing();
        if (request.method === "PATCH") Object.assign(vendor, JSON.parse(request.body));
        return Response.json(vendor);
      }
      if (prefix !== "pg" || resource !== "orders") return missing();
      if (action === "refunds") {
        if (id) return refunds.has(id) ? Response.json(refunds.get(id)) : missing();
        if (request.method === "GET") return Response.json([...refunds.values()].filter((entry) => entry.order_id === orderId));
        const body = JSON.parse(request.body);
        const result = { ...body, order_id: orderId, cf_payment_id: paymentId,
          cf_refund_id: String(90000 + refunds.size), refund_currency: "INR", refund_status: "SUCCESS" };
        refunds.set(body.refund_id, result);
        return Response.json(result);
      }
      if (request.method === "POST") {
        const body = JSON.parse(request.body);
        if (!orders.has(body.order_id)) orders.set(body.order_id, {
          ...body, cf_order_id: String(80000 + orders.size), payment_session_id: `fixture-session-${orders.size}`,
          order_status: "ACTIVE", order_expiry_time: new Date(Date.now() + 1800000).toISOString(),
        });
        return Response.json(orders.get(body.order_id));
      }
      const order = orders.get(orderId);
      if (!order) return missing();
      if (action === "disputes") return Response.json([]);
      if (action === "payments" && id) return Response.json({
        cf_payment_id: id, order_id: orderId, payment_status: "SUCCESS", is_captured: true,
        order_amount: order.order_amount, payment_amount: order.order_amount + (id === "81001" ? 1 : 0),
        order_currency: "INR", payment_currency: "INR",
        ...(id === "82012" ? { payment_completion_time: new Date(Date.now() - 125000).toISOString() } : {}),
      });
      if (action === "payments") return Response.json([]);
      return Response.json(order);
    },
  });
  return { client, orders, refunds, vendors, splits, reconPages, splitSubmissionCount: () => splitSubmissions };
}

export async function startOrderPaymentFixtures(uri, { commerce = false } = {}) {
  const jwtSecret = randomBytes(32).toString("hex");
  const webhookSecret = randomBytes(32).toString("hex");
  const provider = simulatedCashfree(webhookSecret);
  const signer = Fastify();
  await signer.register(fastifyJwt, { secret: jwtSecret });
  await mongoose.connect(uri, { dbName: `postman_${new Types.ObjectId()}` });
  let app;
  async function close() {
    try { await app?.close(); } finally {
      await signer.close();
      try { await mongoose.connection.dropDatabase(); } finally { await mongoose.disconnect(); }
    }
  }
  try {
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    const tokens = { webhook_secret: webhookSecret };
    const state = {};
    async function actor(key, role, props = {}) {
      const user = await userModel.create({ first_name: key, user_type: role, ...props });
      tokens[`${key}_token`] = signer.jwt.sign({ user_id: String(user._id), role }, { expiresIn: "1h" });
      return user;
    }
    const seller = await actor("seller", "seller");
    await actor("other_seller", "seller");
    const admin = await actor("admin", "admin");
    await actor("other_admin", "admin");
    await actor("rider", "delivery_partner", { delivery_partner_status: "available" });
    await actor("other_rider", "delivery_partner", { delivery_partner_status: "available" });
    const shop = await shopModel.create({
      seller_id: seller._id, shop_name: "Fixture shop", shop_address: "Fixture shop address",
      shop_type_id: new Types.ObjectId(), seller_location: { coordinates: [77, 28] },
      operating_hours: { open: "09:00", close: "19:00" },
    });
    for (const [index, scenario] of ["cod", "online", "cancel", "reject", "unavailable"].entries()) {
      const customer = await actor(scenario, "customer", { user_phone_no: String(9000005000 + index) });
      const quantity = scenario === "unavailable" ? 0 : 2;
      const product = await sellerProductModel.create({
        seller_id: seller._id, shop_id: shop._id, product_type: "individual", product_name: "Fixture rice",
        brand_name: "Fixture", product_category_id: new Types.ObjectId(),
        variants: [{ label: "1 kg", quantity_value: 1, quantity_unit: "kg", normalized_value: 1000,
          normalized_unit: "g", seller_sku: scenario, price: 150, product_quantity: quantity, available_quantity: quantity }],
      });
      state[scenario] = { customerId: customer._id, productId: product._id };
      await cartModel.create({ user_id: customer._id, items: [{ seller_product_id: product._id,
        variant_id: product.variants[0]._id, shop_id: shop._id, quantity: 1 }] });
    }
    process.env.CASHFREE_EASY_SPLIT_ENABLED = "true";
    process.env.CASHFREE_VENDOR_SETTLEMENT_SCHEDULE_ID = "1";
    process.env.CASHFREE_REFUND_ADMIN_IDS = String(admin._id);
    process.env.DELIVERY_FEE = "30";
    delete process.env.CASHFREE_SPLIT_AFTER_PAYMENT_WINDOW_MINUTES;
    const verifyFirebaseIdToken = async (token) => {
      const match = /^commerce-phone:(\+91\d{10})$/.exec(token);
      if (!match) throw new InvalidFirebaseIdTokenError();
      return { phone_number: match[1], auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "phone" } };
    };
    const uploadService = createUploadService({ config: {
      R2_ENDPOINT: "https://fixtures.example.test", R2_BUCKET: "commerce-fixtures",
      R2_ACCESS_KEY_ID: "fixture-credential", R2_SECRET_ACCESS_KEY: "fixture-secret",
    } });
    app = buildApp({ connectDatabase: false, jwtSecret, environment: "development",
      cashfreeClient: provider.client, firebaseProjectId: "postman-fixture",
      ...(commerce ? { verifyFirebaseIdToken, uploadService } : {}) });
    const coverage = new Map();
    const routeKey = (method, path) => `${method} ${path.replace(/\/$/, "") || "/"}`;
    if (commerce) {
      app.addHook("onRoute", ({ method, url }) => {
        for (const verb of [method].flat()) {
          if (verb !== "HEAD") coverage.set(routeKey(verb, url), { requests: 0, pastValidation: 0, successful: 0 });
        }
      });
      app.addHook("preHandler", (request, _reply, done) => {
        const route = coverage.get(routeKey(request.method, request.routeOptions.url ?? "/"));
        if (route) route.pastValidation++;
        done();
      });
      app.addHook("onResponse", (request, reply, done) => {
        const route = coverage.get(routeKey(request.method, request.routeOptions.url ?? "/"));
        if (route) {
          route.requests++;
          if (reply.statusCode >= 200 && reply.statusCode < 300) route.successful++;
        }
        done();
      });
    }
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    return { vars: { ...tokens, base_url: baseUrl }, state, provider, coverage, close };
  } catch (error) {
    await close();
    throw error;
  }
}
