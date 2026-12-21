export function readSellerPaymentAccountConfig(env = process.env) {
  const enabled = env.CASHFREE_EASY_SPLIT_ENABLED ?? "false";
  if (!["true", "false"].includes(enabled)) {
    throw new Error("CASHFREE_EASY_SPLIT_ENABLED must be true or false");
  }
  const schedule = env.CASHFREE_VENDOR_SETTLEMENT_SCHEDULE_ID ?? "1";
  const scheduleId = Number(schedule);
  if (!/^\d+$/.test(schedule) || !Number.isSafeInteger(scheduleId) || scheduleId < 1) {
    throw new Error("CASHFREE_VENDOR_SETTLEMENT_SCHEDULE_ID must be a positive integer");
  }
  const window = env.CASHFREE_SPLIT_AFTER_PAYMENT_WINDOW_MINUTES;
  const splitWindowMinutes = window ? Number(window) : undefined;
  if (window && (!/^\d+$/.test(window) || splitWindowMinutes <= 2 || splitWindowMinutes > 2880)) {
    throw new Error("CASHFREE_SPLIT_AFTER_PAYMENT_WINDOW_MINUTES must be an integer from 3 to 2880");
  }
  const refundAdminIds = env.CASHFREE_REFUND_ADMIN_IDS?.trim().split(/\s*,\s*/).filter(Boolean) ?? [];
  if (refundAdminIds.some((id) => !/^[0-9a-f]{24}$/.test(id))) {
    throw new Error("CASHFREE_REFUND_ADMIN_IDS must contain comma-separated admin user IDs");
  }
  return { enabled: enabled === "true", scheduleId, splitWindowMinutes, refundAdminIds };
}
