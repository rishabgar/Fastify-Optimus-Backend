import { randomUUID } from "node:crypto";
import { InvalidFirebaseIdTokenError } from "../../shared/firebase/id-token-verifier.js";
import { HttpError } from "../../shared/http/http-error.js";
import { normalizePhoneNumber } from "../../shared/utils/utility.js";
import { sellerPaymentAccountRepository } from "./seller-payment-account.repository.js";
import { maxDocumentBytes } from "./seller-payment-account.schema.js";

const phoneVerificationSeconds = 5 * 60;
const providerCode = (value) => typeof value === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(value);

function maskedAccount(vendor, vendorId) {
  if (vendor?.vendor_id !== vendorId || !providerCode(vendor.status)) {
    throw new HttpError(502, "Payment provider returned an invalid vendor");
  }
  const number = vendor.bank?.account_number;
  const digits = typeof number === "string" || Number.isSafeInteger(number) ? String(number) : "";
  const documents = Array.isArray(vendor.related_docs) ? vendor.related_docs : [];
  const kyc = documents.filter((document) => providerCode(document?.doc_type) && providerCode(document.status))
    .map(({ doc_type, status }) => ({ doc_type, status }));
  const scheduleId = vendor.schedule_option?.schedule_id;
  return {
    cashfree_vendor_id: vendorId,
    status: vendor.status,
    ...(/^\d{6,35}$/.test(digits) ? { bank_account_last_four: digits.slice(-4) } : {}),
    ...(kyc.length ? { kyc_documents: kyc } : {}),
    ...(Number.isSafeInteger(scheduleId) && scheduleId > 0 ? { settlement_schedule_id: scheduleId } : {}),
  };
}

function vendorDocumentForm(type, base64) {
  const file = Buffer.from(base64, "base64");
  if (file.length > maxDocumentBytes || file.toString("base64") !== base64) {
    throw new HttpError(400, "A valid base64 document up to 2 MB is required");
  }
  const formats = [
    { prefix: Buffer.from("%PDF-"), extension: "pdf", mime: "application/pdf" },
    { prefix: Buffer.from([255, 216, 255]), extension: "jpg", mime: "image/jpeg" },
    { prefix: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), extension: "png", mime: "image/png" },
  ];
  const format = formats.find(({ prefix }) => file.subarray(0, prefix.length).equals(prefix));
  if (!format) throw new HttpError(400, "A PDF, JPEG, or PNG document is required");
  const form = new FormData();
  form.set("doc_type", type);
  form.set("file", new Blob([file], { type: format.mime }), `${type}.${format.extension}`);
  return form;
}

export function createSellerPaymentAccountService({ client, scheduleId, verifyIdToken, repository = sellerPaymentAccountRepository }) {
  const { environment } = client;

  async function getSeller(sellerId, token) {
    const seller = await repository.findSeller(sellerId);
    if (!seller) throw new HttpError(403, "Seller account is unavailable");
    if (token === undefined) return seller;
    let claims;
    try {
      claims = await verifyIdToken(token);
    } catch (error) {
      if (error instanceof InvalidFirebaseIdTokenError) throw new HttpError(401, "Invalid Firebase ID token");
      throw error;
    }
    const now = Math.floor(Date.now() / 1000);
    const verifiedPhone = normalizePhoneNumber(claims?.phone_number);
    if (claims?.firebase?.sign_in_provider !== "phone" || !Number.isFinite(claims.auth_time)
      || claims.auth_time > now || now - claims.auth_time > phoneVerificationSeconds
      || !verifiedPhone || verifiedPhone !== seller.user_phone_no) {
      throw new HttpError(403, "Verify your seller phone number again");
    }
    return seller;
  }

  async function findAccount(sellerId) {
    const account = await repository.findAccount(sellerId, environment);
    if (!account) throw new HttpError(404, "Seller payment account not found");
    return account.cashfree_vendor_id;
  }

  return {
    async activeVendorForSeller(sellerId) {
      const account = await repository.findAccount(sellerId, environment);
      if (!account || !(await repository.findSeller(sellerId))) return undefined;
      const vendor = await client.getVendor(account.cashfree_vendor_id);
      if (vendor?.vendor_id === account.cashfree_vendor_id && vendor.status === "ACTIVE") return vendor.vendor_id;
      return undefined;
    },

    findByVendor(vendorId) {
      return repository.findByVendor(vendorId, environment);
    },

    async applyProviderEvent(event) {
      const { merchant_vendor_id: vendorId, updated_status: status } = event.data ?? {};
      const eventAt = typeof event.event_time === "string" ? new Date(event.event_time) : undefined;
      if (typeof vendorId !== "string" || !/^[A-Za-z0-9_]{1,100}$/.test(vendorId)
        || !providerCode(status) || !Number.isFinite(eventAt?.getTime())) {
        throw new HttpError(400, "Invalid vendor status webhook");
      }
      return { ignored: !(await repository.recordStatus(vendorId, environment, status, eventAt)) };
    },

    async register(sellerId, input) {
      const seller = await getSeller(sellerId, input.firebase_id_token);
      const phone = seller.user_phone_no.match(/^\+91([0-9]{10})$/)?.[1];
      if (!phone) throw new HttpError(400, "Cashfree registration requires an Indian phone number");
      const email = input.email ?? seller.user_email;
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "A valid vendor email is required");
      const account = await repository.reserveAccount(sellerId, environment, `ok_${environment}_${sellerId}`, randomUUID());
      const vendorId = account.cashfree_vendor_id;
      let vendor = await client.getVendor(vendorId);
      if (!vendor) {
        try {
          vendor = await client.createVendor({
            vendor_id: vendorId, status: "ACTIVE", name: input.name, email, phone,
            verify_account: true, dashboard_access: false, schedule_option: scheduleId,
            bank: input.bank, kyc_details: input.kyc_details,
          }, account.registration_key);
        } catch (error) {
          if (error.statusCode !== 502) throw error;
          vendor = await client.getVendor(vendorId);
          if (!vendor) throw error;
        }
      }
      return maskedAccount(vendor, vendorId);
    },

    async get(sellerId) {
      await getSeller(sellerId);
      const vendorId = await findAccount(sellerId);
      const vendor = await client.getVendor(vendorId);
      if (!vendor) throw new HttpError(404, "Seller payment account registration is incomplete");
      return maskedAccount(vendor, vendorId);
    },

    async update(sellerId, input, idempotencyKey) {
      await getSeller(sellerId, input.firebase_id_token);
      const vendorId = await findAccount(sellerId);
      const vendor = await client.updateVendor(vendorId, {
        ...(input.bank ? { bank: input.bank, verify_account: true } : {}),
        ...(input.kyc_details ? { kyc_details: input.kyc_details } : {}),
      }, idempotencyKey);
      return maskedAccount(vendor, vendorId);
    },

    async uploadDocument(sellerId, input, idempotencyKey) {
      await getSeller(sellerId, input.firebase_id_token);
      const vendorId = await findAccount(sellerId);
      const form = vendorDocumentForm(input.doc_type, input.file_base64);
      const document = await client.uploadVendorDocument(vendorId, form, idempotencyKey);
      if (document?.vendor_id !== vendorId || document.doc_type !== input.doc_type || !providerCode(document.status)) {
        throw new HttpError(502, "Payment provider returned an invalid vendor document");
      }
      return { doc_type: document.doc_type, status: document.status };
    },
  };
}
