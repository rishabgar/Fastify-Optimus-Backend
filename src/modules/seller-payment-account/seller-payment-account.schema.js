const bankSchema = {
  type: "object",
  additionalProperties: false,
  required: ["account_number", "account_holder", "ifsc"],
  properties: {
    account_number: { type: "string", pattern: "^[0-9]{6,35}$" },
    account_holder: { type: "string", minLength: 2, maxLength: 100, pattern: "[A-Za-z0-9]" },
    ifsc: { type: "string", pattern: "^[A-Z]{4}0[A-Z0-9]{6}$" },
  },
};

const kycSchema = {
  type: "object",
  additionalProperties: false,
  required: ["account_type", "pan"],
  properties: {
    account_type: { type: "string", enum: ["INDIVIDUAL", "BUSINESS"] },
    business_type: { type: "string", pattern: "^[A-Z_ ]{2,50}$" },
    pan: { type: "string", pattern: "^[A-Z]{5}[0-9]{4}[A-Z]$" },
    gst: { type: "string", pattern: "^[A-Z0-9]{15}$" },
    cin: { type: "string", pattern: "^[A-Z0-9]{21}$" },
  },
};

const phoneToken = { type: "string", minLength: 1, maxLength: 8192 };

export const registrationSchema = {
  type: "object",
  additionalProperties: false,
  required: ["firebase_id_token", "name", "bank", "kyc_details"],
  properties: {
    firebase_id_token: phoneToken,
    name: { type: "string", maxLength: 100, pattern: "^[A-Za-z0-9][A-Za-z0-9 ./&-]{1,99}$" },
    email: { type: "string", format: "email", maxLength: 254 },
    bank: bankSchema,
    kyc_details: kycSchema,
  },
};

export const updateSchema = {
  type: "object",
  additionalProperties: false,
  required: ["firebase_id_token"],
  anyOf: [{ required: ["bank"] }, { required: ["kyc_details"] }],
  properties: { firebase_id_token: phoneToken, bank: bankSchema, kyc_details: kycSchema },
};

export const updateHeaders = {
  type: "object",
  required: ["idempotency-key"],
  properties: { "idempotency-key": { type: "string", format: "uuid" } },
};

export const maxDocumentBytes = 2_000_000;
const maxBase64Chars = 4 * Math.ceil(maxDocumentBytes / 3);
export const documentBodyLimit = maxBase64Chars + 16 * 1024;

export const documentSchema = {
  type: "object",
  additionalProperties: false,
  required: ["firebase_id_token", "doc_type", "file_base64"],
  properties: {
    firebase_id_token: phoneToken,
    doc_type: { type: "string", enum: ["UIDAI_FRONT", "UIDAI_BACK", "DL", "PASSPORT_FRONT", "PASSPORT_BACK", "VOTER_ID", "PAN", "GST", "CIN", "NBFC_CERTIFICATE"] },
    file_base64: { type: "string", minLength: 8, maxLength: maxBase64Chars },
  },
};
