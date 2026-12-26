import { createHmac, timingSafeEqual } from "node:crypto";
import { HttpError } from "../../shared/http/http-error.js";

function readConfig(environment, env) {
  const production = environment === "production";
  const prefix = production ? "CASHFREE_PRODUCTION_" : "CASHFREE_DEVELOPMENT_";
  const setting = (name) => env[prefix + name]?.trim();
  const positiveInteger = (name, fallback) => {
    const value = Number(setting(name) || fallback);
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${prefix}${name} must be a positive integer`);
    return value;
  };
  const apiBaseUrl = new URL(setting("API_BASE_URL") || (production ? "https://api.cashfree.com/pg" : "https://sandbox.cashfree.com/pg"));
  if (apiBaseUrl.protocol !== "https:" || apiBaseUrl.username || apiBaseUrl.password || apiBaseUrl.search || apiBaseUrl.hash) {
    throw new Error(`${prefix}API_BASE_URL must be an HTTPS base URL`);
  }
  const orderMeta = {};
  for (const [name, field] of [["RETURN_URL", "return_url"], ["NOTIFY_URL", "notify_url"]]) {
    const value = setting(name);
    if (!value) continue;
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || (production && url.protocol !== "https:")) {
      throw new Error(`${prefix}${name} must be a valid callback URL`);
    }
    orderMeta[field] = value;
  }
  return {
    environment: production ? "production" : "development",
    baseUrl: apiBaseUrl.href.replace(/\/+$/, ""),
    apiVersion: setting("API_VERSION") || "2025-01-01",
    clientId: setting("CLIENT_ID"),
    clientSecret: setting("CLIENT_SECRET"),
    webhookSecret: setting("WEBHOOK_SECRET") || setting("CLIENT_SECRET"),
    requestTimeoutMs: positiveInteger("REQUEST_TIMEOUT_MS", 8000),
    sessionMinutes: positiveInteger("SESSION_MINUTES", 30),
    orderMeta,
  };
}

export function createCashfreeClient({ environment = process.env.environment ?? process.env.NODE_ENV, env = process.env, fetcher = fetch } = {}) {
  const config = readConfig(environment, env);
  const orderPath = (orderId) => `/orders/${encodeURIComponent(orderId)}`;

  async function request(path, { body, method = body ? "POST" : "GET", apiVersion = config.apiVersion, idempotencyKey, allowMissing = false } = {}) {
    if (!config.clientId || !config.clientSecret) throw new HttpError(503, "Online payment is not configured");
    const multipart = body instanceof FormData;
    let response;
    try {
      response = await fetcher(config.baseUrl + path, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(config.requestTimeoutMs),
        headers: {
          accept: "application/json",
          "x-api-version": apiVersion,
          "x-client-id": config.clientId,
          "x-client-secret": config.clientSecret,
          ...(body && !multipart ? { "content-type": "application/json" } : {}),
          ...(idempotencyKey ? { "x-idempotency-key": idempotencyKey } : {}),
        },
        ...(body ? { body: multipart ? body : JSON.stringify(body) } : {}),
      });
      if (allowMissing && response.status === 404) return null;
      if (response.ok) return await response.json();
    } catch {
      throw new HttpError(502, "Payment provider is temporarily unavailable");
    }
    throw new HttpError(502, "Payment provider rejected the request");
  }

  return {
    environment: config.environment,

    isConfigured() {
      return Boolean(config.clientId && config.clientSecret);
    },

    sessionExpiry() {
      return new Date(Date.now() + config.sessionMinutes * 60_000);
    },

    createOrder({ orderId, amount, currency, customer, expiresAt, idempotencyKey }) {
      return request("/orders", {
        idempotencyKey,
        body: {
          order_id: orderId, order_amount: amount, order_currency: currency,
          order_expiry_time: expiresAt.toISOString(),
          customer_details: {
            customer_id: String(customer.id), customer_phone: customer.phone,
            ...(customer.name ? { customer_name: customer.name } : {}),
          },
          ...(Object.keys(config.orderMeta).length ? { order_meta: config.orderMeta } : {}),
        },
      });
    },

    getOrder(orderId) {
      return request(orderPath(orderId), { allowMissing: true });
    },

    getPayments(orderId) {
      return request(`${orderPath(orderId)}/payments`);
    },

    getPayment(orderId, paymentId) {
      return request(`${orderPath(orderId)}/payments/${encodeURIComponent(paymentId)}`);
    },

    createVendor(body, idempotencyKey) {
      return request("/easy-split/vendors", { body, idempotencyKey, apiVersion: "2026-01-01" });
    },

    getVendor(vendorId) {
      return request(`/easy-split/vendors/${encodeURIComponent(vendorId)}`, { allowMissing: true, apiVersion: "2026-01-01" });
    },

    updateVendor(vendorId, body, idempotencyKey) {
      return request(`/easy-split/vendors/${encodeURIComponent(vendorId)}`, { method: "PATCH", body, idempotencyKey, apiVersion: "2026-01-01" });
    },

    uploadVendorDocument(vendorId, body, idempotencyKey) {
      return request(`/easy-split/vendor-docs/${encodeURIComponent(vendorId)}`, { body, idempotencyKey, apiVersion: "2026-01-01" });
    },

    getOrderSplits(orderId) {
      return request(`/easy-split/orders/${encodeURIComponent(orderId)}`, { apiVersion: "2026-01-01", allowMissing: true });
    },

    splitAfterPayment(orderId, splits, idempotencyKey) {
      return request(`/easy-split/orders/${encodeURIComponent(orderId)}/split`, {
        body: { split: splits, disable_split: true }, idempotencyKey, apiVersion: "2026-01-01",
      });
    },

    getOrderRefunds(orderId) {
      return request(`${orderPath(orderId)}/refunds`);
    },

    getRefund(orderId, refundId) {
      return request(`${orderPath(orderId)}/refunds/${encodeURIComponent(refundId)}`, { allowMissing: true });
    },

    createRefund(orderId, body, idempotencyKey) {
      return request(`${orderPath(orderId)}/refunds`, { body, idempotencyKey });
    },

    getOrderDisputes(orderId) {
      return request(`${orderPath(orderId)}/disputes`);
    },

    getVendorReconciliation(settlementId, cursor) {
      return request("/recon/vendor", {
        apiVersion: "2026-01-01",
        body: { pagination: { limit: 20, cursor }, filters: { settlement_id: settlementId } },
      });
    },

    verifySignature({ payload, signature, timestamp }) {
      if (!config.webhookSecret) throw new HttpError(503, "Payment webhook is not configured");
      if (!Buffer.isBuffer(payload) || typeof signature !== "string" || typeof timestamp !== "string" || !/^\d{1,20}$/.test(timestamp)) return false;
      const expected = createHmac("sha256", config.webhookSecret).update(timestamp).update(payload).digest("base64");
      const received = Buffer.from(signature);
      return expected.length === received.length && timingSafeEqual(Buffer.from(expected), received);
    },
  };
}
