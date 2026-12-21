import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createCashfreeClient } from "./cashfree.client.js";

test("Cashfree uses only the selected environment's credentials, callbacks and endpoint", async () => {
  const env = {
    CASHFREE_DEVELOPMENT_CLIENT_ID: "sandbox-id",
    CASHFREE_DEVELOPMENT_CLIENT_SECRET: "sandbox-secret",
    CASHFREE_DEVELOPMENT_RETURN_URL: "http://localhost:3000/return",
    CASHFREE_PRODUCTION_CLIENT_ID: "production-id",
    CASHFREE_PRODUCTION_CLIENT_SECRET: "production-secret",
    CASHFREE_PRODUCTION_API_VERSION: "2025-01-01",
    CASHFREE_PRODUCTION_NOTIFY_URL: "https://example.test/payments/cashfree/webhook",
  };
  const call = {
    orderId: "ORDER-1", amount: 12, currency: "INR", customer: { id: "123", phone: "9999999999" },
    expiresAt: new Date("2030-01-01T01:00:00Z"), idempotencyKey: "test-key",
  };
  for (const [environment, host, profile] of [
    ["production", "api.cashfree.com", "production"],
    ["development", "sandbox.cashfree.com", "sandbox"],
  ]) {
    const client = createCashfreeClient({ env, environment, fetcher: async (url, options) => {
      assert.equal(url, `https://${host}/pg/orders`);
      assert.equal(options.headers["x-client-id"], `${profile}-id`);
      assert.equal(options.headers["x-client-secret"], `${profile}-secret`);
      assert.equal(options.headers["x-idempotency-key"], call.idempotencyKey);
      assert.equal(JSON.parse(options.body).order_amount, call.amount);
      assert.deepEqual(JSON.parse(options.body).order_meta, environment === "production"
        ? { notify_url: env.CASHFREE_PRODUCTION_NOTIFY_URL }
        : { return_url: env.CASHFREE_DEVELOPMENT_RETURN_URL });
      return Response.json({ order_id: call.orderId });
    } });
    assert.deepEqual(await client.createOrder(call), { order_id: call.orderId });
  }
  const client = createCashfreeClient({ env: { CASHFREE_DEVELOPMENT_CLIENT_ID: "sandbox-id" }, environment: "production" });
  await assert.rejects(client.getOrder("ORDER-1"), { statusCode: 503 });
});

test("Cashfree verifies the exact received bytes", () => {
  const secret = "test-webhook-secret";
  const client = createCashfreeClient({ env: { CASHFREE_DEVELOPMENT_WEBHOOK_SECRET: secret }, environment: "development" });
  const payload = Buffer.from('{ "amount": 100.00 }');
  const timestamp = "1700000000000";
  const signature = createHmac("sha256", secret).update(timestamp).update(payload).digest("base64");
  assert.equal(client.verifySignature({ payload, signature, timestamp }), true);
  assert.equal(client.verifySignature({ payload: Buffer.from('{"amount":100}'), signature, timestamp }), false);
  assert.equal(client.verifySignature({ payload, signature }), false);
});
