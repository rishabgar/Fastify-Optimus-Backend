import { createHash } from "node:crypto";
import { HttpError } from "./http-error.js";

export function requestFingerprint(body) {
  const canonical = JSON.stringify(body, (_key, value) => {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function assertIdempotentReplay(matches) {
  if (!matches) throw new HttpError(409, "Idempotency key has already been used with a different request");
}
