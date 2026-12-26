import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerErrorHandlers } from "../../shared/http/error-handler.js";
import { createCashfreeClient } from "../payment/cashfree.client.js";
import sellerPaymentAccountModule, { createSellerPaymentAccountService } from "./index.js";

const sellerId = "507f1f77bcf86cd799439011";
const phone = "+919000000000";
const input = {
  firebase_id_token: "fake-phone-token",
  name: "Test Vendor",
  bank: { account_number: "0000012345", account_holder: "Test Vendor", ifsc: "ABCD0123456" },
  kyc_details: { account_type: "INDIVIDUAL", pan: "ABCDE1234F" },
};

test("seller registration retries with the saved vendor ID and exposes only masked details", async () => {
  let account;
  let remote;
  let requests = 0;
  const service = createSellerPaymentAccountService({
    scheduleId: 1,
    verifyIdToken: async () => ({ firebase: { sign_in_provider: "phone" }, phone_number: phone, auth_time: Date.now() / 1000 - 1 }),
    repository: {
      findSeller: async (id) => id === sellerId ? { user_phone_no: phone, user_email: "vendor@example.test" } : null,
      reserveAccount: async (_id, _env, vendorId, key) => account ??= { cashfree_vendor_id: vendorId, registration_key: key },
      findAccount: async () => account,
    },
    client: {
      environment: "development",
      getVendor: async () => remote,
      createVendor: async (body, key) => {
        requests += 1;
        assert.equal(key, account.registration_key);
        assert.equal(body.verify_account, true);
        assert.equal(body.schedule_option, 1);
        assert.equal(body.phone, "9000000000");
        assert.equal(body.bank.account_number, input.bank.account_number);
        remote = {
          vendor_id: body.vendor_id, status: "IN_BENE_CREATION", bank: body.bank,
          related_docs: [{ doc_type: "PAN_NUMBER", doc_value: input.kyc_details.pan, status: "IN_REVIEW" }],
          schedule_option: { schedule_id: 1 },
        };
        throw Object.assign(new Error("Timed out after creating vendor"), { statusCode: 502 });
      },
    },
  });
  const first = await service.register(sellerId, input);
  assert.deepEqual(first, {
    cashfree_vendor_id: `ok_development_${sellerId}`, status: "IN_BENE_CREATION",
    bank_account_last_four: "2345", kyc_documents: [{ doc_type: "PAN_NUMBER", status: "IN_REVIEW" }],
    settlement_schedule_id: 1,
  });
  assert.deepEqual(await service.register(sellerId, input), first);
  assert.deepEqual(await service.get(sellerId), first);
  assert.equal(requests, 1);
  await assert.rejects(service.get("not-the-seller"), { statusCode: 403 });
});

test("bank changes reject a different phone and stale authentication before requesting Cashfree", async () => {
  for (const [verifiedPhone, age] of [["+919000000001", 1], [phone, 301]]) {
    const service = createSellerPaymentAccountService({
      client: { environment: "development", updateVendor: () => assert.fail("unexpected provider request") },
      repository: { findSeller: async () => ({ user_phone_no: phone }) },
      verifyIdToken: async () => ({
        phone_number: verifiedPhone, auth_time: Math.floor(Date.now() / 1000) - age,
        firebase: { sign_in_provider: "phone" },
      }),
    });
    await assert.rejects(service.update(sellerId, input, "key"), { statusCode: 403 });
  }
});

test("payment-account routes derive seller ownership from JWT and require an update key", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  registerErrorHandlers(app);
  let sign;
  await app.register(async (scope) => {
    await sellerPaymentAccountModule(scope, {
      jwtSecret: "unit-test-secret",
      service: {
        get: async (id) => ({ id }),
        update: async () => assert.fail("unvalidated request reached service"),
      },
    });
    sign = scope.jwt.sign;
  }, { prefix: "/seller/payment-account" });
  const auth = (role) => ({ authorization: `Bearer ${sign({ user_id: sellerId, role })}` });
  const url = "/seller/payment-account";
  assert.equal((await app.inject({ url, headers: auth("customer") })).statusCode, 403);
  const response = await app.inject({ url, headers: auth("seller") });
  assert.deepEqual(response.json().data, { id: sellerId });
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal((await app.inject({ url, method: "PATCH", headers: auth("seller"), payload: input })).statusCode, 400);
});

test("document upload uses Cashfree multipart and returns only document type and status", async () => {
  const vendorId = "test_vendor";
  const key = "ccee5de9-27cc-4f9e-982b-a51997596688";
  const pdf = Buffer.from("%PDF-1.4 test fixture");
  let calls = 0;
  const client = createCashfreeClient({
    env: { CASHFREE_DEVELOPMENT_CLIENT_ID: "test-id", CASHFREE_DEVELOPMENT_CLIENT_SECRET: "test-secret" },
    environment: "development",
    fetcher: async (url, options) => {
      calls += 1;
      assert.equal(url, `https://sandbox.cashfree.com/pg/easy-split/vendor-docs/${vendorId}`);
      assert.equal(options.method, "POST");
      assert.equal(options.headers["content-type"], undefined);
      assert.equal(options.headers["x-api-version"], "2026-01-01");
      assert.equal(options.headers["x-idempotency-key"], key);
      assert.equal(options.body.get("doc_type"), "PAN");
      assert.deepEqual(Buffer.from(await options.body.get("file").arrayBuffer()), pdf);
      return Response.json({ vendor_id: vendorId, doc_type: "PAN", status: "IN_REVIEW", doc_value: "private/provider/file" });
    },
  });
  const service = createSellerPaymentAccountService({
    client,
    repository: {
      findSeller: async () => ({ user_phone_no: phone }),
      findAccount: async () => ({ cashfree_vendor_id: vendorId }),
    },
    verifyIdToken: async () => ({ phone_number: phone, auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "phone" } }),
  });
  const request = { firebase_id_token: "mock-token", doc_type: "PAN", file_base64: pdf.toString("base64") };
  await assert.rejects(service.uploadDocument(sellerId, { ...request, file_base64: Buffer.from("plain text").toString("base64") }, key), { statusCode: 400 });
  assert.deepEqual(await service.uploadDocument(sellerId, request, key), { doc_type: "PAN", status: "IN_REVIEW" });
  assert.equal(calls, 1);
});
