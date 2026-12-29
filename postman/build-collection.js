import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { STATUS_CODES } from "node:http";
import { runInNewContext } from "node:vm";
import { buildApp } from "../app.js";
import { createCashfreeClient } from "../src/modules/payment/cashfree.client.js";
import { createOnlinePaymentService } from "../src/modules/payment/online-payment.service.js";
import sellerPaymentAccountModule from "../src/modules/seller-payment-account/index.js";
import sellerSettlementModule from "../src/modules/seller-settlement/index.js";
import { fixtureServices, ids, requestBodies, sellerPaymentServices } from "./fixtures.js";

const defaults = {
  baseUrl: "http://localhost:3000",
  ...ids, latitude: "12.9716", longitude: "77.5946",
  adminEmail: "admin@example.com", adminPassword: "",
  sellerEmail: "seller@example.com", customerPhone: "+12025550111",
  adminToken: "", sellerToken: "", customerToken: "", deliveryPartnerToken: "",
  pickupOtp: "", customerOtp: "", firebaseIdToken: "",
  bankAccountNumber: "", testPan: "", documentBase64: "",
  orderIdempotencyKey: "", refundIdempotencyKey: "", sellerAccountIdempotencyKey: "", sellerDocumentIdempotencyKey: "",
  cashfreeWebhookSignature: "", cashfreeMalformedWebhookSignature: "", cashfreeWebhookTimestamp: "",
  runMutations: "false", enableDevToken: "true", enableEasySplit: "false", enableRefunds: "false",
};
const testValues = {
  ...defaults, adminPassword: "QA-only-password-123", pickupOtp: "123456", customerOtp: "654321",
  firebaseIdToken: "firebase-test-fixture", bankAccountNumber: "123456789", testPan: "AAAAA1234A",
  documentBase64: "JVBERi0xLjQK", orderIdempotencyKey: "postman-qa-order-1",
  refundIdempotencyKey: "11111111-1111-4111-8111-111111111111",
  sellerAccountIdempotencyKey: "22222222-2222-4222-8222-222222222222",
  sellerDocumentIdempotencyKey: "33333333-3333-4333-8333-333333333333",
};

const jwtSecret = randomBytes(32).toString("hex");
const webhookSecret = randomBytes(32).toString("hex");
const gateway = createCashfreeClient({ environment: "development", env: { CASHFREE_DEVELOPMENT_WEBHOOK_SECRET: webhookSecret } });
const online = createOnlinePaymentService(gateway);
const buyerAuth = "{{customerToken}}";
const roleAuth = {
  requireAdmin: "{{adminToken}}", requireSeller: "{{sellerToken}}",
  requireDeliveryPartner: "{{deliveryPartnerToken}}", requireCustomer: buyerAuth, requireAuthenticated: buyerAuth,
  requireOrderViewer: buyerAuth,
};
const created = new Set([
  "POST /auth/admin/signup", "POST /auth/seller/signup", "POST /auth/customer/signup", "POST /auth/delivery-partner/signup",
  "POST /product/admin/create", "POST /product/seller/create", "POST /orders", "POST /cart",
  "POST /shop-types", "POST /admin/coupons", "POST /shopFavourites/:shop_id",
]);
const queryExamples = {
  "/shop": { shop_id: "{{shop_id}}" },
  "/shop/nearby": { longitude: "{{longitude}}", latitude: "{{latitude}}" },
  "/shopFavourites": { longitude: "{{longitude}}", latitude: "{{latitude}}" },
  "/categories": { shop_type_id: "{{shop_type_id}}" },
  "/orders/seller": { status: "active", page: 1, limit: 10 },
  "/orders/delivery/earnings-by-date": { date: "2026-12-29" },
  "/cart/seller_product_id/:seller_product_id/shop_id/:shop_id/product_category_id/:product_category_id": { user_id: "{{user_id}}" },
};
const names = {
  "/admin/coupons": "Coupons", "/coupons": "Coupons", "/auth": "Authentication",
  "/users": "Users", "/cart": "Cart", "/health": "Health", "/categories": "Categories",
  "/product": "Products", "/shop-types": "Shop types", "/shop": "Shops", "/shopFavourites": "Shop favourites",
  "/orders": "Orders", "/payments": "Payments", "/uploads": "Uploads",
  "/seller/payment-account": "Seller payment account", "/seller": "Seller settlements",
};
const webhookPath = "/payments/cashfree/webhook";
const knownUnprotected = new Set(["POST /shop-types", "DELETE /cart/seller_product_id/:seller_product_id/shop_id/:shop_id/product_category_id/:product_category_id"]);
const feature = (path) => path === "/auth/dev/token" ? "enableDevToken"
  : path.startsWith("/seller/") ? "enableEasySplit"
  : path.startsWith("/payments/admin/") ? "enableRefunds" : undefined;
const writeMethods = new Set(["POST", "PATCH", "DELETE", "PUT"]);
const readOnlyPosts = new Set(["/auth/admin/login", "/auth/dev/token", "/auth/delivery-partner/verify-phone"]);
const trimRoute = (url) => url === "/" ? url : url.replace(/\/$/, "");

function registerExtraRoutes(app) {
  app.register(sellerPaymentAccountModule, {
    prefix: "/seller/payment-account", jwtSecret, service: sellerPaymentServices.account,
  });
  app.register(sellerSettlementModule, {
    prefix: "/seller", jwtSecret, service: sellerPaymentServices.settlements, workers: [],
  });
}

function collectRoutes(app) {
  const routes = new Map();
  app.addHook("onRoute", (route) => {
    for (const method of [route.method].flat()) {
      const path = trimRoute(route.url);
      const key = `${method} ${path}`;
      const guard = [route.onRequest].flat().find((hook) => roleAuth[hook?.name]);
      routes.set(key, { method, path, schema: route.schema ?? {}, guard: guard?.name });
    }
  });
  return routes;
}

function interpolate(value, values) {
  return value.replaceAll(/\{\{(\w+)\}\}/g, (_match, key) => {
    assert.ok(Object.hasOwn(values, key), `Unknown variable ${key}`);
    return values[key];
  });
}

function sampleRequest(route) {
  const { method, path, schema, guard } = route;
  const request = {
    method, path: path.replaceAll(/:(\w+)/g, "{{$1}}"),
    ...(queryExamples[path] ? { query: { ...queryExamples[path] } } : {}),
    ...(guard ? { token: roleAuth[guard] } : {}),
  };
  const body = requestBodies[`${method} ${path}`];
  if (schema.body) assert.ok(body, `Missing request body for ${method} ${path}`);
  if (body) request.body = structuredClone(body);
  if (path === webhookPath) {
    request.headers = { "x-webhook-timestamp": "{{cashfreeWebhookTimestamp}}", "x-webhook-signature": "{{cashfreeWebhookSignature}}" };
  } else if (schema.headers?.properties?.["idempotency-key"]) {
    const key = path.startsWith("/payments/") ? "refundIdempotencyKey"
      : path.endsWith("/documents") ? "sellerDocumentIdempotencyKey"
      : path.startsWith("/seller/") ? "sellerAccountIdempotencyKey" : "orderIdempotencyKey";
    request.headers = { "Idempotency-Key": `{{${key}}}` };
  }
  return request;
}

function edgeCases(route, base) {
  const { method, path, guard, schema } = route;
  const tests = [];
  const add = (name, code, changes) => tests.push({ name, code, request: { ...base, ...changes } });
  const parameter = /:(\w+)/.exec(path)?.[1];

  if (guard) {
    add("Missing bearer token", 401, { token: undefined });
    if (guard === "requireAuthenticated") {
      add("Malformed bearer token", 401, { token: "invalid-token" });
    } else if (guard === "requireOrderViewer") {
      add("Seller order details", 200, { token: roleAuth.requireSeller });
      add("Wrong role", 403, { token: roleAuth.requireDeliveryPartner });
    } else {
      add("Wrong role", 403, { token: guard === "requireCustomer" ? roleAuth.requireSeller : buyerAuth });
    }
  }
  if (path === webhookPath) {
    add("Missing webhook signature", 401, { headers: {} });
    add("Invalid webhook signature", 401, { headers: { "x-webhook-timestamp": "1700000000000", "x-webhook-signature": "invalid" } });
    add("Signed malformed webhook JSON", 400, {
      raw: "{", body: undefined,
      headers: { ...base.headers, "x-webhook-signature": "{{cashfreeMalformedWebhookSignature}}" },
    });
    return tests;
  }
  if (parameter) {
    const invalid = base.path.replace(`{{${parameter}}}`, "invalid-id");
    add(`Malformed ${parameter}`, 400, { path: invalid });
  }
  if (schema.querystring) {
    const properties = schema.querystring.properties ?? {};
    if (properties.limit?.maximum) {
      add("Pagination limit above maximum", 400, { query: { ...base.query, limit: properties.limit.maximum + 1 } });
    } else if (path === "/categories") {
      add("Missing category selector", 400, { query: {} });
      add("Conflicting category selectors", 400, { query: { ...base.query, shop_id: "{{shop_id}}" } });
      add("Invalid optional bearer token", 401, { token: "invalid-token" });
    } else {
      const [field, constraint] = Object.entries(properties).find(([, rule]) => rule.enum || rule.pattern || rule.type === "number") ?? [];
      if (field) {
        const invalid = constraint.enum ? "not-a-valid-option" : constraint.type === "number" ? "not-a-number" : "invalid-id";
        add(`Invalid query ${field}`, 400, { query: { ...base.query, [field]: invalid } });
      }
    }
  }
  if (path === "/orders/seller") {
    add("Delivered seller orders", 200, { query: { ...base.query, status: "delivered" } });
    add("Rejected and cancelled seller orders", 200, { query: { ...base.query, status: "rejected_cancelled" } });
    add("Unsupported seller order status filter", 400, { query: { ...base.query, status: "unknown" } });
  }
  if (path === "/orders/delivery/earnings-by-date") {
    add("All-time earnings", 200, { query: {} });
    add("Invalid date format", 400, { query: { date: "29-12-2026" } });
  }
  if (schema.body) {
    const required = schema.body.required?.[0];
    if (required) {
      const body = structuredClone(base.body);
      delete body[required];
      add(`Missing required ${required}`, 400, { body });
    }
    const body = structuredClone(base.body);
    const meaningful = {
      "/auth/admin/login": ["user_email", "invalid-email"],
      "/auth/admin/signup": ["user_email", "invalid-email"],
      "/auth/customer/signup": ["user_phone_no", "12"],
      "/auth/seller/signup": ["coordinates", [181, 12]],
      "/product/admin/create": ["variants", []],
      "/product/seller/create": ["variants", []],
      "/cart": ["quantity", 0],
      "/orders": ["payment_method", "cheque"],
      "/uploads/presigned-url": ["content_type", "application/pdf"],
      "/shop-types": ["shop_type_name", ""],
      "/seller/payment-account/documents": ["doc_type", "OTHER"],
    }[path];
    if (meaningful) {
      const [field, value] = meaningful;
      body[field] = value;
      add(`Invalid ${field}`, 400, { body });
    } else if (Object.hasOwn(body, "otp")) {
      add("OTP must have six digits", 400, { body: { ...body, otp: "12345" } });
    } else {
      add("Malformed JSON", 400, { raw: "{", body: undefined });
    }
  }
  if (schema.headers?.required?.includes("idempotency-key")) {
    add("Missing Idempotency-Key", 400, { headers: {} });
    add("Malformed Idempotency-Key", 400, { headers: { "Idempotency-Key": "not-a-uuid" } });
  } else if (path === "/orders" && method === "POST") {
    add("Idempotency key too short", 400, { headers: { "Idempotency-Key": "short" } });
  }
  if (method === "GET" && path === "/health") {
    add("Empty probe query value", 200, { query: { probe: "" } });
    add("Unsupported write method", 404, { method: "POST" });
  }
  if (method === "HEAD" && path === "/health") {
    add("Empty probe query value", 200, { query: { probe: "" } });
    add("Unknown probe path", 404, { path: "/health/not-a-probe" });
  }
  if (method === "POST" && path === "/shopFavourites/:shop_id") {
    add("Already favourited", 200, {});
    add("Invalid note type", 400, { body: { note: 123 } });
  }
  if (path === "/shop-types" && method === "POST") {
    add("Duplicate shop type", 409, {});
  }
  if (path === "/auth/admin/login") {
    add("Incorrect password", 401, { body: { ...base.body, password: "wrong-demo-password" } });
  }
  if (path === "/cart" && ["POST", "PATCH"].includes(method)) {
    add("Quantity exceeds fixture stock", 409, { body: { ...base.body, quantity: 999999 } });
    add("Well-formed but unavailable variant", 404, { body: { ...base.body, variant_id: "000000000000000000000099" } });
  }
  if (path === "/product/details/:product_id") {
    add("Well-formed but missing product", 404, { path: base.path.replace("{{product_id}}", "000000000000000000000099") });
  }
  assert.ok(tests.length >= 2 || method === "HEAD" || method === "GET", `Missing edge cases for ${method} ${path}`);
  if (tests.length === 1 && parameter) {
    add("Unknown path suffix", 404, { path: base.path + "/not-a-route/extra" });
  }
  if (tests.length === 1 && schema.querystring) {
    const field = Object.keys(schema.querystring.properties)[0];
    add(`Duplicate query parameter ${field}`, 400, { query: { ...base.query, [field]: ["invalid", "invalid"] } });
  }
  assert.ok(tests.length >= 2, `Expected at least two edge cases for ${method} ${path}`);
  return tests;
}

function routeUrl(request) {
  const query = Object.entries(request.query ?? {}).flatMap(([name, value]) => [value].flat().map((entry) =>
    `${name}=${String(entry).includes("{{") ? entry : encodeURIComponent(entry)}`));
  return request.path + (query.length ? "?" + query.join("&") : "");
}

function serializeBody(request) {
  return request.raw ?? (request.body !== undefined ? JSON.stringify(request.body, null, 2) : undefined);
}

function postmanRequest(request, description) {
  const raw = serializeBody(request);
  const headers = Object.entries(request.headers ?? {});
  const query = Object.entries(request.query ?? {}).flatMap(([key, value]) => [value].flat().map((entry) => ({ key, value: String(entry) })));
  return {
    method: request.method,
    auth: request.token ? { type: "bearer", bearer: [{ key: "token", value: request.token, type: "string" }] } : { type: "noauth" },
    header: [...(raw === undefined ? [] : [{ key: "Content-Type", value: "application/json" }]), ...headers.map(([key, value]) => ({ key, value }))],
    url: { raw: "{{baseUrl}}" + routeUrl(request), host: ["{{baseUrl}}"], path: request.path.slice(1).split("/"), ...(query.length && { query }) },
    ...(raw !== undefined && { body: { mode: "raw", raw, options: { raw: { language: "json" } } } }),
    ...(description && { description }),
  };
}

async function send(baseUrl, request) {
  const values = { ...testValues, baseUrl };
  const headers = Object.fromEntries(request.header.map(({ key, value }) => [key.toLowerCase(), interpolate(value, values)]));
  if (request.auth.type === "bearer") {
    headers.authorization = "Bearer " + interpolate(request.auth.bearer[0].value, values);
  }
  const url = interpolate(request.url.raw, values);
  assert.equal(new URL(url).origin, baseUrl);
  const payload = request.body && interpolate(request.body.raw, values);
  const signature = request.header.find(({ key }) => key === "x-webhook-signature");
  if (new URL(url).pathname === webhookPath && signature?.value.startsWith("{{")) {
    headers["x-webhook-signature"] = createHmac("sha256", webhookSecret).update(headers["x-webhook-timestamp"]).update(payload).digest("base64");
  }
  const response = await fetch(url, {
    method: request.method, headers, body: payload, signal: AbortSignal.timeout(5000),
  });
  const body = await response.text();
  return { statusCode: response.status, headers: Object.fromEntries(response.headers), body, json: () => JSON.parse(body) };
}

function responseScript(codes, head, requiredDataKeys, cacheControl, successRoute) {
  return [
    'pm.test("Expected HTTP status", function () {',
    `  if (!${JSON.stringify(codes)}.includes(pm.response.code)) throw new Error("Unexpected HTTP status " + pm.response.code);`,
    '});',
    head ? 'pm.test("HEAD response has an empty body", function () { if (pm.response.text() !== "") throw new Error("Unexpected HEAD body"); });' : [
      'pm.test("Response matches the API envelope", function () {',
      '  const result = pm.response.json();',
      '  if (Object.keys(result).sort().join(",") !== "data,message,status") throw new Error("Unexpected envelope keys");',
      '  if (typeof result.message !== "string" || !result.message.length) throw new Error("Missing response message");',
      `  if (result.status !== "${codes[0] < 400 ? "success" : "fail"}") throw new Error("Unexpected response status");`,
      ...(codes[0] >= 400 ? ['  if (result.data !== null) throw new Error("Unexpected error data");'] : []),
      ...(requiredDataKeys.length ? [
        `  for (const key of ${JSON.stringify(requiredDataKeys)}) {`,
        '    if (!result.data || !Object.prototype.hasOwnProperty.call(result.data, key)) throw new Error("Missing data field " + key);',
        '  }',
      ] : []),
      '});',
    ].join("\n"),
    ...(successRoute === "GET /orders/:order_id" ? [
      'pm.test("Shop order details omit commission fields", function () {',
      '  for (const shop of pm.response.json().data.shop_orders) {',
      '    if ("commission_pct" in shop || "commission_amount" in shop) throw new Error("Unexpected commission fields");',
      '  }',
      '});',
    ] : []),
    ...(successRoute === "GET /orders/seller" ? [
      'pm.test("Seller list includes the fulfillment status of each shop order", function () {',
      '  for (const order of pm.response.json().data.items) {',
      '    if (Object.keys(order).sort().join(",") !== "order_id,payment_method,payment_status,shop_orders") throw new Error("Unexpected seller order fields");',
      '    for (const shop of order.shop_orders) {',
      '      if (Object.keys(shop).sort().join(",") !== "items,shop_order_id,status") throw new Error("Unexpected shop order fields");',
      '      if (!["processing", "accepted", "packed", "out_for_delivery", "delivered", "rejected", "cancelled"].includes(shop.status)) throw new Error("Invalid shop order status");',
      '    }',
      '  }',
      '});',
    ] : []),
    ...(successRoute === "GET /orders/seller/summary" ? [
      'pm.test("Seller summary contains only income and counts", function () {',
      '  const data = pm.response.json().data;',
      '  const { income } = data;',
      '  const counts = ["active_order_count", "delivered_order_count", "rejected_cancelled_order_count", "monthly_order_count", "total_order_count"];',
      '  if (Object.keys(data).length !== counts.length + 1) throw new Error("Unexpected seller summary fields");',
      '  for (const key of counts) {',
      '    if (!Number.isInteger(data[key]) || data[key] < 0) throw new Error("Invalid order count for " + key);',
      '  }',
      '  for (const period of ["today", "month", "week", "year"]) {',
      '    if (!Number.isFinite(income?.[period]) || income[period] < 0) throw new Error("Invalid income for " + period);',
      '  }',
      '});',
    ] : []),
    ...(cacheControl === "no-store" ? ['pm.test("Sensitive response is not cacheable", function () { if (pm.response.headers.get("Cache-Control") !== "no-store") throw new Error("Expected Cache-Control no-store"); });'] : []),
  ];
}

function example(name, originalRequest, result, synthetic) {
  let body = originalRequest.method === "HEAD" ? "" : result.body;
  if (body) {
    const value = result.json();
    if (typeof value.data?.token === "string") value.data.token = "<JWT returned for the test account>";
    body = JSON.stringify(value, null, 2);
  }
  return {
    name: `${result.statusCode} ${name}${synthetic ? " (fixture-backed)" : ""}`,
    originalRequest, status: STATUS_CODES[result.statusCode], code: result.statusCode,
    header: Object.entries(result.headers).filter(([key]) => ["content-type", "cache-control"].includes(key))
      .map(([key, value]) => ({ key, value: String(value) })),
    body, _postman_previewlanguage: body ? "json" : "text",
  };
}

function event(listen, exec) {
  return { listen, script: { type: "text/javascript", exec } };
}

function setupEvents(route, test) {
  const flag = feature(route.path);
  const guards = [];
  if (flag) guards.push(`pm.variables.get("${flag}") !== "true"`);
  const needsInitialWrite = test.name === "Duplicate shop type";
  if ((test.code < 400 || needsInitialWrite) && writeMethods.has(test.request.method) && !readOnlyPosts.has(route.path)) {
    guards.push('pm.variables.get("runMutations") !== "true"');
  }
  if (test.name === "Signed malformed webhook JSON") guards.push('!pm.variables.get("cashfreeMalformedWebhookSignature")', '!pm.variables.get("cashfreeWebhookTimestamp")');
  return guards.length ? [event("prerequest", [`if (${guards.join(" || ")}) pm.execution.skipRequest();`])] : [];
}

function description(route) {
  const { method, path, schema, guard } = route;
  const lines = [`Backend contract for ${method} ${path}.`];
  if (guard === "requireOrderViewer") {
    lines.push("Use a customer bearer token for the order you placed, or a seller bearer token for an order containing your shop orders. The seller response shows your shop orders, fulfillment details, and payment method and status. Both roles can view eligible archived orders.");
  } else if (guard) {
    lines.push(`Bearer authentication uses ${roleAuth[guard]}.`);
  }
  if (knownUnprotected.has(`${method} ${path}`)) lines.push("The current route registration has no bearer-authentication hook.");
  if (feature(path)) lines.push(`Requires ${feature(path)}=true in the collection and the corresponding server configuration.`);
  if (schema.querystring) lines.push(`Query fields: ${Object.keys(schema.querystring.properties ?? {}).join(", ")}.`);
  if (schema.body?.properties) lines.push(`JSON body fields: ${Object.keys(schema.body.properties).join(", ")}.`);
  if (path === "/orders/seller") lines.push("Each entry in shop_orders includes its fulfillment status. Use status=active for processing, accepted, packed, and out-for-delivery shop orders. Orders with a processing shop order appear first, and each group is newest first. Use status=delivered or status=rejected_cancelled to include matching current and archived shop orders, newest first.");
  if (path === "/orders/seller/summary") lines.push("Returns monthly and all-time shop-order counts, all-time counts by status, and INR income for today, this month, this week, and this year. The monthly count uses the order placement date in Asia/Kolkata. Weeks start Monday.");
  if (path === "/orders/delivery/earnings-by-date") lines.push("Returns paginated order earnings for the authenticated delivery partner, newest first. Optional date uses YYYY-MM-DD in Asia/Kolkata. Omit date for all-time earnings. The total covers all matching orders across all pages.");
  if (path === webhookPath) lines.push("Use sandbox provider headers signed for the exact raw body. The fixture event only demonstrates an authenticated ignored event.");
  if (path !== "/orders/seller/summary" && (path.startsWith("/orders/") || path.startsWith("/payments/orders/"))) lines.push("Use an independently seeded order in the required state for this request.");
  return lines.join("\n\n");
}

async function buildCollection() {
  const originalConfig = process.env.CASHFREE_EASY_SPLIT_ENABLED;
  const originalRefundAdmins = process.env.CASHFREE_REFUND_ADMIN_IDS;
  process.env.CASHFREE_EASY_SPLIT_ENABLED = "false";
  const app = buildApp({
    environment: "development", connectDatabase: false, jwtSecret, cashfreeClient: gateway,
    ...fixtureServices(online.webhook),
  });
  const routes = collectRoutes(app);
  registerExtraRoutes(app);
  app.register(async (instance) => {
    const { default: fastifyJwt } = await import("@fastify/jwt");
    await instance.register(fastifyJwt, { secret: jwtSecret });
    for (const [role, variable, id] of [
      ["admin", "adminToken", ids.admin_id], ["seller", "sellerToken", ids.seller_id],
      ["customer", "customerToken", ids.user_id], ["delivery_partner", "deliveryPartnerToken", ids.delivery_partner_id],
    ]) testValues[variable] = instance.jwt.sign({ user_id: id, role });
  });
  await app.ready();

  process.env.CASHFREE_EASY_SPLIT_ENABLED = "true";
  process.env.CASHFREE_REFUND_ADMIN_IDS = ids.admin_id;
  const inventory = buildApp({
    environment: "development", connectDatabase: false, jwtSecret,
    cashfreeClient: { environment: "development", isConfigured: () => true },
    verifyFirebaseIdToken: async () => { throw new Error("Inventory cannot verify Firebase tokens"); },
  });
  const expected = collectRoutes(inventory);
  try {
    await inventory.ready();
    assert.deepEqual([...routes.keys()].sort(), [...expected.keys()].sort(), "Fixture app route coverage drift");
  } finally {
    await inventory.close();
    if (originalConfig === undefined) delete process.env.CASHFREE_EASY_SPLIT_ENABLED;
    else process.env.CASHFREE_EASY_SPLIT_ENABLED = originalConfig;
    if (originalRefundAdmins === undefined) delete process.env.CASHFREE_REFUND_ADMIN_IDS;
    else process.env.CASHFREE_REFUND_ADMIN_IDS = originalRefundAdmins;
  }

  testValues.cashfreeWebhookTimestamp = "1700000000000";
  const groups = new Map();
  let assertions = 0;
  let errorCount = 0;
  let requestCount = 0;
  try {
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    for (const [key, route] of routes) {
      const folderName = Object.entries(names).find(([prefix]) => route.path === prefix || route.path.startsWith(prefix + "/"))?.[1];
      assert.ok(folderName, `Unclassified ${key}`);
      if (!groups.has(folderName)) groups.set(folderName, { name: folderName, item: [] });
      const base = sampleRequest(route);
      const success = { name: "Successful request", code: created.has(key) ? 201 : 200, request: base };
      const tests = [success, ...edgeCases(route, base)];
      const primary = postmanRequest(base, description(route));
      const cases = [];
      const examples = [];
      for (const test of tests) {
        const original = test === success ? primary : postmanRequest(test.request);
        const result = await send(address, original);
        assert.equal(result.statusCode, test.code, `${key} | ${test.name} | ${result.body}`);
        const codes = test === success && key === "POST /shopFavourites/:shop_id" ? [200, 201] : [test.code];
        const required = test.code < 400 ? route.schema.response?.[test.code]?.properties?.data?.required ?? [] : [];
        const checks = responseScript(codes, test.request.method === "HEAD", required, result.headers["cache-control"], test.code === 200 ? key : undefined);
        runInNewContext(checks.join("\n"), {
          pm: {
            response: {
              code: result.statusCode, json: result.json, text: () => result.body,
              headers: { get: (key) => result.headers[key.toLowerCase()] },
            },
            test: (_name, check) => { check(); assertions++; },
          },
        });
        const saved = example(test.name, original, result, test.code < 400 && !route.path.startsWith("/health") && route.path !== webhookPath);
        examples.push(saved);
        requestCount++;
        if (test.code >= 400) errorCount++;
        cases.push({
          name: test.name, request: original,
          event: [...setupEvents(route, test), event("test", checks)], response: [saved],
        });
      }
      cases[0].response = examples;
      groups.get(folderName).item.push({ name: key, item: cases });
    }
  } finally {
    await app.close();
  }
  const collection = {
    info: {
      name: "Optimuskart API",
      description: "Registered Optimuskart HTTP routes with saved success and error responses and runnable edge cases. Set collection variables for a disposable test deployment. Successful responses marked fixture-backed were captured from real Fastify routes with stubbed service dependencies. Positive writes require runMutations=true.",
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    variable: Object.entries(defaults).map(([key, value]) => ({ key, value, type: "string" })),
    item: [...groups.values()],
  };
  const json = JSON.stringify(collection, null, 2) + "\n";
  if (process.argv.includes("--check")) {
    const { readFileSync } = await import("node:fs");
    assert.equal(readFileSync(new URL("./Optimuskart.postman_collection.json", import.meta.url), "utf8").replaceAll("\r\n", "\n"), json, "Collection output is out of date. Regenerate with node postman/build-collection.js.");
  } else writeFileSync(new URL("./Optimuskart.postman_collection.json", import.meta.url), json);
  console.log(`Verified ${routes.size} routes, ${requestCount} requests, ${errorCount} error cases, ${assertions} assertions.`);
}

await buildCollection();
