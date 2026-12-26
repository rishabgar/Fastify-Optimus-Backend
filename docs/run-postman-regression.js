import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { startContractServer } from "./postman-contract-server.js";
import { createOrderPaymentCollection } from "./postman-order-payment-cases.js";
import { startOrderPaymentFixtures } from "./postman-order-payment-fixtures.js";
import cartModel from "../src/modules/cart/cart.model.js";
import orderModel from "../src/modules/order/order.model.js";
import orderHistoryModel from "../src/modules/order/order-history.model.js";
import paymentModel from "../src/modules/payment/payment.model.js";
import paymentEventModel from "../src/modules/payment/payment-event.model.js";
import paymentRefundModel from "../src/modules/payment/payment-refund.model.js";
import rewardTransactionModel from "../src/modules/reward/reward-transaction.model.js";
import sellerProductModel from "../src/modules/seller-product/seller-product.model.js";

const require = createRequire(import.meta.url);
const newman = require(process.env.POSTMAN_NEWMAN_MODULE || "newman");
const capturePath = new URL("./postman-regression-latest-responses.json", import.meta.url);
const secretField = /token|password|signature|(^|_)otp$|payment_session_id|payment_link|upload_url|account_number|^code$/i;

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key,
    secretField.test(key) ? "[redacted]" : redact(entry),
  ]));
}

export async function runCollection(collection, values, target, folders, captureVariables) {
  const entries = [];
  const summary = await new Promise((resolve, reject) => {
    newman.run({
      collection, folder: folders,
      envVar: Object.entries(values).map(([key, value]) => ({ key, value })),
      timeoutRequest: 12000, timeoutScript: 5000,
    }, (error, run) => error ? reject(error) : resolve(run))
      .on("item", (error, execution) => {
        const response = execution.executions?.[0]?.response;
        const raw = response?.text();
        let body;
        if (raw) {
          try { body = redact(JSON.parse(raw)); } catch { body = "[non-JSON response omitted]"; }
        }
        entries.push({
          name: execution.item.name, method: execution.item.request.method,
          url: execution.item.request.url.toString(), status: response?.code,
          responseTimeMs: response?.responseTime,
          contentType: response?.headers.get("content-type"),
          cacheControl: response?.headers.get("cache-control"), body,
          ...(error ? { transportError: error.message } : {}),
        });
      });
  });
  // Use the runner summary as the source of assertion results and response evidence.
  for (const [index, execution] of summary.run.executions.entries()) {
    const entry = entries[index];
    if (!entry) continue;
    if (entry.status === undefined && execution.response) {
      const response = execution.response;
      entry.status = response.code;
      entry.responseTimeMs = response.responseTime;
      entry.contentType = response.headers.get("content-type");
      entry.cacheControl = response.headers.get("cache-control");
      try { entry.body = redact(response.json()); } catch { entry.body = "[non-JSON response omitted]"; }
    }
    entry.assertions = (execution.assertions ?? []).map(({ assertion, error, skipped }) => ({
      name: assertion, passed: !error && !skipped, ...(error ? { error: error.message } : {}),
    }));
  }
  const { requests, assertions } = summary.run.stats;
  if (captureVariables) captureVariables(summary.environment.values.toObject());
  const failures = summary.run.failures.map(({ error, source }) => ({ request: source.name, reason: error.message }));
  const result = { target, capturedAt: new Date().toISOString(), requests, assertions, failures, entries };
  console.log(JSON.stringify({ target, requests, assertions, failures }));
  return result;
}

export async function verifyDatabase({ state, provider }) {
  const checks = [];
  function check(name, actual, expected) {
    checks.push({ name, actual, expected, passed: JSON.stringify(actual) === JSON.stringify(expected) });
  }
  for (const [scenario, { customerId, productId }] of Object.entries(state)) {
    const [product, cart, active, history, payments, rewards] = await Promise.all([
      sellerProductModel.findById(productId).lean(), cartModel.findOne({ user_id: customerId }).lean(),
      orderModel.countDocuments({ customer_id: customerId }), orderHistoryModel.find({ customer_id: customerId }).lean(),
      paymentModel.find({ customer_id: customerId }).lean(),
      rewardTransactionModel.find({ user_id: customerId, type: "earned" }).lean(),
    ]);
    const delivered = scenario === "cod" || scenario === "online";
    const unavailable = scenario === "unavailable";
    const quantity = delivered ? 1 : unavailable ? 0 : 2;
    const variant = product.variants[0];
    check(`${scenario} stock [physical, available, reserved]`,
      [variant.product_quantity, variant.available_quantity, variant.reserved_quantity], [quantity, quantity, 0]);
    check(`${scenario} cart item count`, cart.items.length, unavailable ? 1 : 0);
    check(`${scenario} active order count`, active, 0);
    check(`${scenario} archived order statuses`, history.map(({ status }) => status), unavailable ? [] : [delivered ? "delivered" : "cancelled"]);
    check(`${scenario} payment statuses`, payments.map(({ status }) => status), delivered ? [scenario === "cod" ? "paid" : "partially_refunded"] : []);
    check(`${scenario} earned rewards`, rewards.map(({ amount }) => amount), delivered ? [180] : []);
  }
  const events = await paymentEventModel.find({ _id: { $in: ["development:81001", "development:81002"] } }).sort("_id").lean();
  check("Mismatched and correct capture outcomes", events.map(({ outcome }) => outcome), ["requires_review", "applied"]);
  check("One failed provider event persisted", await paymentEventModel.countDocuments({ _id: "development:failed:81000", outcome: "failed_attempt" }), 1);
  check("Provider order creation count", provider.orders.size, 1);
  check("Provider refund submission count", provider.refunds.size, 1);
  check("Local successful refund count", await paymentRefundModel.countDocuments({ status: "success" }), 1);
  return checks;
}

export async function runNodeIntegration(uri) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--test", "src/modules/order/order.integration.test.js"], {
      env: { ...process.env, ORDER_TEST_MONGODB_URI: uri }, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, output }));
  });
}

async function main() {
  const results = [];
  const collection = JSON.parse(await readFile(new URL("./optimuskart-api-regression.postman_collection.json", import.meta.url)));
  const development = await startContractServer();
  try {
    const production = await startContractServer({ production: true });
    try {
      results.push(await runCollection(collection, {
        base_url: development.baseUrl, production_base_url: production.baseUrl, ...development.tokens,
      }, "Loopback Fastify HTTP contract", ["HTTP contract", "Production registration"]));
    } finally {
      await production.app.close();
    }
  } finally {
    await development.app.close();
  }
  let databaseChecks;
  let orderIntegration;
  const mongoModule = process.env.POSTMAN_MONGO_MODULE;
  if (mongoModule) {
    const { MongoMemoryReplSet } = require(mongoModule);
    const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    try {
      const uri = replSet.getUri();
      orderIntegration = await runNodeIntegration(uri);
      console.log(orderIntegration.output.split("\n").slice(-12).join("\n"));
      const fixture = await startOrderPaymentFixtures(uri);
      try {
        const stateful = createOrderPaymentCollection();
        await writeFile(new URL("./optimuskart-order-payment.postman_collection.json", import.meta.url), `${JSON.stringify(stateful, null, 2)}\n`);
        results.push(await runCollection(stateful, fixture.vars, "Loopback Fastify, disposable MongoDB replica set, simulated Cashfree"));
        databaseChecks = await verifyDatabase(fixture);
        console.log(JSON.stringify({ databaseChecks: databaseChecks.length, failed: databaseChecks.filter(({ passed }) => !passed) }));
      } finally {
        await fixture.close();
      }
    } finally {
      await replSet.stop();
    }
  }
  await writeFile(capturePath, `${JSON.stringify({ results, databaseChecks, orderIntegration }, null, 2)}\n`);
  process.exitCode = Number(results.some(({ failures }) => failures.length)
    || databaseChecks?.some(({ passed }) => !passed) || Boolean(orderIntegration?.exitCode));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
