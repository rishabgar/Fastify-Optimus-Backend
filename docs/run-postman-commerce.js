import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { startContractServer } from "./postman-contract-server.js";
import { startOrderPaymentFixtures } from "./postman-order-payment-fixtures.js";
import { createOrderPaymentCollection } from "./postman-order-payment-cases.js";
import {
  cancelCouponOrder, checkoutCouponCampaigns, commerceSetup, deliverRaceWinners, multiShopCollection, prepareRace,
  raceRequest, redeemCheckoutCoupon, reserveCheckoutCoupon, retryAfterRelease, settlementWebhookCollection, viewReconciledSettlements,
} from "./postman-commerce-cases.js";
import { runCollection, verifyDatabase, runNodeIntegration } from "./run-postman-regression.js";
import { savePostmanExamples } from "./postman-saved-examples.js";
import cartModel from "../src/modules/cart/cart.model.js";
import { createCouponAssignmentService } from "../src/modules/coupon/coupon-assignment.service.js";
import userCouponModel from "../src/modules/coupon/user-coupon.model.js";
import orderModel from "../src/modules/order/order.model.js";
import orderHistoryModel from "../src/modules/order/order-history.model.js";
import paymentModel from "../src/modules/payment/payment.model.js";
import sellerObligationModel from "../src/modules/seller-settlement/seller-obligation.model.js";
import sellerSettlementModel from "../src/modules/seller-settlement/seller-settlement.model.js";
import settlementAllocationModel from "../src/modules/seller-settlement/seller-settlement-allocation.model.js";
import sellerSplitModel from "../src/modules/seller-settlement/seller-split.model.js";
import { createSellerReconciliationService, createSellerSplitService } from "../src/modules/seller-settlement/index.js";
import { createSellerPaymentAccountService } from "../src/modules/seller-payment-account/index.js";
import { runInTransaction } from "../src/shared/database/transaction.js";
import sellerProductModel from "../src/modules/seller-product/seller-product.model.js";
import shopModel from "../src/modules/shop/shop.model.js";
import { userModel } from "../src/modules/user/user.model.js";

const require = createRequire(import.meta.url);
const { MongoMemoryReplSet } = require(process.env.POSTMAN_MONGO_MODULE || "mongodb-memory-server-core");
const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
const target = "Fastify and a real on-disk MongoDB replica set. Cashfree transport and Firebase phone verification are simulated.";
const results = [];
const databaseChecks = [];
const exported = [];
const examples = [];
const notes = [];
const readers = [1, 2, 3];
const orderIntegration = await runNodeIntegration(mongo.getUri()).catch((error) => ({ exitCode: 1, output: error.message }));
let coverage = [];
let version;
let fixture;

function recordRun(collection, result, folders) {
  results.push(result);
  try {
    examples.push(savePostmanExamples(collection, result, folders));
  } catch (error) {
    notes.push(error.message);
  }
}

function assertData(flow, name, actual, expected) {
  databaseChecks.push({ flow, name, actual, expected, passed: JSON.stringify(actual) === JSON.stringify(expected) });
}

async function variantStock(productId) {
  if (!productId) return undefined;
  const item = await sellerProductModel.findById(productId).lean();
  const variant = item?.variants[0];
  if (variant) return [variant.product_quantity, variant.available_quantity, variant.reserved_quantity];
}

async function inspectMulti(method, vars) {
  const flow = `three shops, ${method}`;
  const orderId = vars[`three_${method}_order`];
  if (!orderId) return assertData(flow, "Parent order exists", false, true);
  const [archived, live, payments, obligations] = await Promise.all([
    orderHistoryModel.findById(orderId).lean(), orderModel.countDocuments({ _id: orderId }),
    paymentModel.find({ order_id: orderId }).lean(), sellerObligationModel.find({ order_id: orderId }).lean(),
  ]);
  assertData(flow, "One archived delivered order and no active copy", [archived?.status ?? "missing", live], ["delivered", 0]);
  assertData(flow, "All three shop orders delivered", archived?.shop_orders.map(({ status }) => status), ["delivered", "delivered", "delivered"]);
  assertData(flow, "One payment for full order", payments.map((p) => [p.status, p.amount, p.paid_via]),
    [["paid", 630, method === "cod" ? "delivery_partner_cash" : "cashfree"]]);
  assertData(flow, "All three sellers have separate obligations", new Set(obligations.map((o) => String(o.seller_id))).size, 3);
  assertData(flow, "Settlement funding state for each seller", [...new Set(obligations.map((o) => o.funding_status))],
    [method === "cod" ? "pending_funding" : "allocated"]);
  assertData(flow, "Seller obligations equal the archived earnings", obligations.map((o) => o.amount_paise).sort((a, b) => a - b),
    archived?.shop_orders.map((o) => Math.round(o.seller_earning * 100)).sort((a, b) => a - b));
  const expected = method === "cod" ? 3 : 2;
  for (const n of readers) assertData(flow, `Shop ${n} inventory after delivery`, await variantStock(vars[`multi${n}_product`]), [expected, expected, 0]);
}

async function verifyCouponLifecycle(vars, run) {
  const flow = "checkout coupon lifecycle";
  await run(checkoutCouponCampaigns());
  const userId = vars.commerce_customer_1_id;
  if (!vars.checkout_coupon || !vars.first_order_coupon || !userId) {
    assertData(flow, "Coupon campaigns and customer are available", false, true);
    return;
  }
  const assignment = createCouponAssignmentService();
  for (const couponId of [vars.checkout_coupon, vars.first_order_coupon]) {
    await assignment.assignEligibleCouponToUser(userId, couponId);
  }
  const assignmentFilter = { user_id: userId, coupon_id: vars.checkout_coupon };
  await run(reserveCheckoutCoupon());
  const reserved = await userCouponModel.findOne(assignmentFilter).lean();
  assertData(flow, "Placing an order reserves the coupon for that order", [reserved?.status, String(reserved?.order_id)], ["reserved", vars.coupon_first_order]);
  await run(cancelCouponOrder());
  const released = await userCouponModel.findOne(assignmentFilter).lean();
  assertData(flow, "Cancellation restores the assignment and releases its order link", [released?.status, released?.order_id == null], ["assigned", true]);
  await run(redeemCheckoutCoupon());
  const consumed = await userCouponModel.findOne(assignmentFilter).lean();
  assertData(flow, "Delivering consumes the coupon exactly once", [consumed?.status, String(consumed?.order_id)], ["used", vars.coupon_second_order]);
  assertData(flow, "First-order coupon remained assigned after an ineligible attempt", await userCouponModel.countDocuments({
    user_id: userId, coupon_id: vars.first_order_coupon, status: "assigned",
  }), 1);
  assertData(flow, "Coupon rollback and delivery preserve inventory", await variantStock(vars.multi1_product), [1, 1, 0]);
}

async function verifySplitAndSettlements(fixture, vars, run) {
  const flow = "three-seller Easy Split and settlement reconciliation";
  const orderId = vars.three_online_order;
  if (!orderId) return assertData(flow, "Delivered online order exists", false, true);
  const [order, payment] = await Promise.all([
    orderHistoryModel.findOne({ _id: orderId, status: "delivered" }).lean(),
    paymentModel.findOne({ order_id: orderId, status: "paid" }).lean(),
  ]);
  if (!order || !payment) return assertData(flow, "Delivered prepaid order is available", false, true);
  const { provider } = fixture;
  const client = provider.client;
  const accounts = createSellerPaymentAccountService({ client });
  const split = createSellerSplitService({ client, activeVendorForSeller: accounts.activeVendorForSeller, windowMinutes: 60 });
  await runInTransaction((session) => split.queue(order, payment, session));
  const before = await sellerSplitModel.findById(payment._id).lean();
  assertData(flow, "Split is due only after delivery and the capture delay", before?.next_attempt_at?.getTime(),
    Math.max(order.delivery.delivered_at.getTime(), payment.gateway.captured_at?.getTime() + 120000));
  const errors = [];
  await split.runNext((error) => errors.push(error.message));
  await split.runNext((error) => errors.push(error.message));
  const job = await sellerSplitModel.findById(payment._id).lean();
  const providerOrder = provider.splits.get(payment.gateway.merchant_order_id);
  assertData(flow, "Worker reports no error and provider receives one split", [errors.length, provider.splitSubmissionCount()], [0, 1]);
  assertData(flow, "One submitted MongoDB job binds all three sellers", [job?.status, job?.shares.length], ["submitted", 3]);
  assertData(flow, "Provider amounts match customer-funded seller shares",
    providerOrder?.vendors.map(({ settlement_amount }) => Math.round(settlement_amount * 100)).sort((a, b) => a - b),
    payment.seller_funding.sellers.map(({ customer_funded_paise }) => customer_funded_paise).sort((a, b) => a - b));
  if (job?.status !== "submitted") return;

  const time = new Date().toISOString();
  const receipts = readers.map((n) => {
    const share = job.shares.find(({ seller_id }) => String(seller_id) === vars[`commerce_seller_${n}_id`]);
    const settlementId = String(93000 + n);
    const vendorId = share.cashfree_vendor_id;
    const moneyPaise = share.amount_paise;
    const utr = `FIXTURE-COMMERCE-${n}`;
    provider.reconPages.set(settlementId, [{ type: "transaction", entity_id: job.gateway_payment_id,
      credit: moneyPaise / 100, currency: "INR", settled: true, settlement_id: settlementId,
      merchant_vendor_id: vendorId, settlement_utr: utr, merchant_order_id: job.merchant_order_id }]);
    return { n, settlementId, moneyPaise, body: {
      event_time: time, type: "VENDOR_SETTLEMENT_SUCCESS", data: { settlement: {
        settlement_id: settlementId, vendor_id: vendorId, status: "SUCCESS", settled_on: time,
        amount_settled: moneyPaise / 100, utr,
      } },
    } };
  });
  await run(settlementWebhookCollection(receipts));
  const ids = receipts.map(({ settlementId }) => settlementId);
  const batches = await sellerSettlementModel.find({ cashfree_settlement_id: { $in: ids } }).lean();
  assertData(flow, "Three settlement batches scheduled at least 15 minutes after the reported settlement", batches.filter((batch) =>
    batch.recon_at >= new Date(new Date(time).getTime() + 900000)).length, 3);
  // Make the fixture jobs due after checking the normal schedule.
  await sellerSettlementModel.updateMany({ cashfree_settlement_id: { $in: ids } }, { $set: { recon_at: new Date(0) } });
  const reconciliation = createSellerReconciliationService({ client });
  for (const _receipt of receipts) await reconciliation.runNext((error) => errors.push(error.message));
  const rerun = await reconciliation.runNext((error) => errors.push(error.message));
  const allocations = await settlementAllocationModel.find({ order_id: orderId }).lean();
  assertData(flow, "Exactly one allocation per seller after reconciliation and worker retry", [allocations.length, rerun, errors], [3, false, []]);
  assertData(flow, "Settlement credits match simulated shares in paise", allocations.map(({ amount_paise }) => amount_paise).sort((a, b) => a - b),
    receipts.map(({ moneyPaise }) => moneyPaise).sort((a, b) => a - b));
  await run(viewReconciledSettlements(receipts));
}

try {
  fixture = await startOrderPaymentFixtures(mongo.getUri(), { commerce: true });
  const { version: actualVersion } = await orderModel.db.db.admin().command({ buildInfo: 1 });
  version = actualVersion;
  const vars = { ...fixture.vars, customer_token: fixture.vars.cod_token, delivery_partner_token: fixture.vars.rider_token };
  const existing = JSON.parse(await readFile(new URL("./optimuskart-api-regression.postman_collection.json", import.meta.url)));
  const baseline = createOrderPaymentCollection();
  recordRun(baseline, await runCollection(baseline, vars, "Order/payment regression on MongoDB"));
  databaseChecks.push(...(await verifyDatabase(fixture)).map((check) => ({ flow: "order/payment regression", ...check })));

  async function run(collection, { keepVariables = true, exportCollection = true } = {}) {
    if (exportCollection) exported.push({ name: collection.info.name, item: collection.item });
    const result = await runCollection(collection, { ...vars }, collection.info.name, undefined,
      keepVariables ? (values) => Object.assign(vars, values) : undefined);
    recordRun(collection, result);
    return result;
  }

  await run(commerceSetup());
  const sellers = readers.map((n) => vars[`commerce_seller_${n}_id`]).filter(Boolean);
  const customers = readers.map((n) => vars[`commerce_customer_${n}_id`]).filter(Boolean);
  assertData("signup", "Three sellers persisted", await userModel.countDocuments({ _id: { $in: sellers }, user_type: "seller" }), 3);
  assertData("signup", "Three customers persisted", await userModel.countDocuments({ _id: { $in: customers }, user_type: "customer" }), 3);
  assertData("signup", "Three shops owned by those sellers", await shopModel.countDocuments({ _id: { $in: readers.map((n) => vars[`commerce_shop_${n}`]).filter(Boolean) }, seller_id: { $in: sellers } }), 3);
  assertData("Easy Split accounts", "Only three simulated vendor records for three sellers", fixture.provider.vendors.size, 3);

  for (const method of ["cod", "online"]) {
    await run(multiShopCollection(method));
    await inspectMulti(method, vars);
  }
  await verifySplitAndSettlements(fixture, vars, run);
  await verifyCouponLifecycle(vars, run);

  for (const [stock, capacity] of [["fullrace", 3], ["limitedrace", 2]]) {
    await run(prepareRace(stock));
    assertData(stock, "Adding to three carts never reserves stock", await variantStock(vars[`${stock}_product`]), [capacity, capacity, 0]);
    const checked = await Promise.all(readers.map(async (n) => {
      const collection = raceRequest(stock, n);
      const outcome = await run(collection, { keepVariables: false });
      const response = outcome.entries[0];
      if (response?.status === 201) {
        const id = `${stock}_${n}`;
        vars[`${id}_order`] = response.body.data.order_id;
        vars[`${id}_shop_1`] = response.body.data.shop_orders[0].shop_order_id;
      }
      return { n, status: response?.status };
    }));
    const winners = checked.filter(({ status }) => status === 201).map(({ n }) => n);
    const losers = checked.filter(({ status }) => status === 409).map(({ n }) => n);
    assertData(stock, "Concurrent checkout HTTP status distribution", checked.map(({ status }) => status).sort(), capacity === 3 ? [201, 201, 201] : [201, 201, 409]);
    assertData(stock, "Available stock never goes negative and all units are reserved", await variantStock(vars[`${stock}_product`]), [capacity, 0, capacity]);
    const orders = winners.map((n) => vars[`${stock}_${n}_order`]);
    assertData(stock, "Each success created a distinct active order", await orderModel.countDocuments({ _id: { $in: orders } }), capacity);
    assertData(stock, "Only the customers who lost the race retain that cart item", await cartModel.countDocuments({ user_id: { $in: customers }, "items.seller_product_id": vars[`${stock}_product`] }), 3 - capacity);
    if (capacity === 3 && winners.length === 3) {
      await run(deliverRaceWinners(stock, winners));
      assertData(stock, "No units remain after three deliveries", await variantStock(vars[`${stock}_product`]), [0, 0, 0]);
      assertData(stock, "Three orders archived as delivered", await orderHistoryModel.countDocuments({ _id: { $in: orders }, status: "delivered" }), 3);
      assertData(stock, "Three independent cash payments were recorded", await paymentModel.countDocuments({ order_id: { $in: orders }, amount: 110, status: "paid" }), 3);
    } else if (capacity === 2 && winners.length === 2 && losers.length === 1) {
      await run(retryAfterRelease(winners, losers[0]));
      const orderIds = [...orders, vars[`limitedrace_${losers[0]}_order`]].filter(Boolean);
      assertData(stock, "Released stock restored after retry and final cancellations", await variantStock(vars[`${stock}_product`]), [2, 2, 0]);
      assertData(stock, "Three orders archived as cancelled", await orderHistoryModel.countDocuments({ _id: { $in: orderIds }, status: "cancelled" }), 3);
      assertData(stock, "Cancelled orders did not create payments", await paymentModel.countDocuments({ order_id: { $in: orderIds } }), 0);
    } else notes.push(`${stock} fulfilment could not run because checkout did not produce the expected winners and losers.`);
  }

  // Run broad contract cases on the same database-backed application.
  const contractFolders = ["HTTP contract"];
  recordRun(existing, await runCollection(existing, vars, "All saved HTTP contract cases against the database-backed app", contractFolders), contractFolders);
  const production = await startContractServer({ production: true });
  try {
    const folders = ["Production registration"];
    recordRun(existing, await runCollection(existing, { ...vars, production_base_url: production.baseUrl },
      "Production route registration and feature gates", folders), folders);
  } finally {
    await production.app.close();
  }
  coverage = [...fixture.coverage].map(([route, counts]) => ({ route, ...counts })).sort((a, b) => a.route.localeCompare(b.route));
  for (const { route, successful } of coverage) {
    if (!successful) notes.push(`No successful response captured for ${route}`);
  }
} catch (error) {
  notes.push(error.message);
  console.error(error);
} finally {
  try { await fixture?.close(); } finally { await mongo.stop(); }
}

await writeFile(new URL("./optimuskart-commerce.postman_collection.json", import.meta.url), `${JSON.stringify({
  info: { name: "Optimuskart MongoDB Commerce Flows", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" }, item: exported,
}, null, 2)}\n`);
await writeFile(new URL("./optimuskart-full-retest.postman_collection.json", import.meta.url), `${JSON.stringify({
  info: {
    name: "Optimuskart Full API Retest with Saved Responses",
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    description: "Observed and redacted response examples from the isolated MongoDB retest. Run docs/run-postman-commerce.js to provision fresh fixtures and execute dependent and concurrent requests in the correct order.",
  },
  variable: [{ key: "base_url", value: "http://127.0.0.1:3100" }, { key: "production_base_url", value: "http://127.0.0.1:3101" }],
  item: examples,
}, null, 2)}\n`);
await writeFile(new URL("./postman-commerce-responses.json", import.meta.url), `${JSON.stringify({
  target, mongoVersion: version, results, databaseChecks, orderIntegration, coverage, notes,
}, null, 2)}\n`);
console.log(JSON.stringify({ version, requests: results.reduce((total, run) => total + run.requests.total, 0),
  databaseFailed: databaseChecks.filter(({ passed }) => !passed), integrationExit: orderIntegration.exitCode,
  registered: coverage.length, hit: coverage.filter((route) => route.requests).length,
  successful: coverage.filter((route) => route.successful).length, notes }));
process.exitCode = Number(notes.length > 0 || orderIntegration.exitCode !== 0 || databaseChecks.some(({ passed }) => !passed)
  || results.some((run) => run.failures.length > 0));
