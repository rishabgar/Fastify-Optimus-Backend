import { runInTransaction } from "../../shared/database/transaction.js";
import { allocatePaise } from "../../shared/utils/allocate-paise.js";
import { sellerReconciliationRepository } from "./seller-reconciliation.repository.js";

function parsedPaise(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(value))) return undefined;
  const amount = Number(value);
  const paise = Math.round(amount * 100);
  return Number.isSafeInteger(paise) && paise > 0 && paise / 100 === amount ? paise : undefined;
}

export function createSellerReconciliationService({ client, repository = sellerReconciliationRepository }) {
  async function recordAllocation(settlement, row, session) {
    if (row.type !== "transaction") return true;
    const entityId = typeof row.entity_id === "string" || Number.isSafeInteger(row.entity_id) ? String(row.entity_id) : "";
    const amount = parsedPaise(row.credit);
    if (!amount || row.settled !== true || !/^\d+$/.test(entityId) || row.currency !== "INR"
      || String(row.settlement_id) !== settlement.cashfree_settlement_id
      || row.merchant_vendor_id !== settlement.cashfree_vendor_id
      || (settlement.utr && row.settlement_utr !== settlement.utr)
      || typeof row.merchant_order_id !== "string") return false;
    if (await repository.existingAllocation(settlement._id, entityId, session)) return true;
    const split = await repository.lockSubmittedSplit(settlement, row.merchant_order_id, entityId, session);
    if (!split) return false;
    const obligations = await repository.obligationsForSeller(split.order_id, settlement.seller_id, session);
    const paid = await repository.settledAmounts(split.order_id, settlement.seller_id, session);
    const paidByShop = new Map(paid.map((entry) => [String(entry._id), entry.amount]));
    const remaining = obligations.map((obligation) => (obligation.customer_funded_paise ?? 0)
      - (paidByShop.get(String(obligation.shop_order_id)) ?? 0));
    if (remaining.some((balance) => balance < 0) || remaining.reduce((sum, balance) => sum + balance, 0) < amount) return false;
    const portions = allocatePaise(remaining, amount);
    await repository.writeAllocations(obligations.flatMap((obligation, index) => portions[index] ? [{
      settlement_id: settlement._id, provider_entity_id: entityId,
      order_id: split.order_id, shop_order_id: obligation.shop_order_id, seller_id: settlement.seller_id,
      amount_paise: portions[index],
    }] : []), session);
    return true;
  }

  return {
    async runNext(onError) {
      const settlement = await repository.claim(client.environment);
      if (!settlement) return false;
      try {
        const settlementId = Number(settlement.cashfree_settlement_id);
        if (!Number.isSafeInteger(settlementId)) throw new Error("Cashfree settlement ID requires manual reconciliation");
        const page = await client.getVendorReconciliation(settlementId, settlement.recon_cursor ?? null);
        if (!Array.isArray(page?.data) || (!page.data.length && !settlement.recon_cursor)
          || (page.cursor != null && typeof page.cursor !== "string") || (page.cursor && page.cursor === settlement.recon_cursor)) {
          throw new Error("Cashfree settlement reconciliation page is unavailable");
        }
        await runInTransaction(async (session) => {
          const locked = await repository.lock(settlement, session);
          if (!locked.matchedCount) return;
          let issue = settlement.reconciliation_issue;
          for (const row of page.data) {
            if (!await recordAllocation(settlement, row, session)) issue = "unmatched_provider_transaction";
          }
          await repository.finish(settlement, {
            ...(issue ? { reconciliation_issue: issue } : {}), recon_attempts: 0,
            ...(page.cursor ? { recon_at: new Date(), recon_cursor: page.cursor } : { reconciled_at: new Date() }),
          }, page.cursor ? {} : { recon_at: 1, recon_cursor: 1 }, session);
        });
      } catch (error) {
        onError(error, settlement._id);
        const retry = settlement.recon_attempts < 8;
        await repository.finish(settlement, retry ? { recon_at: new Date(Date.now() + 30 * 60_000) }
          : { reconciliation_issue: "provider_reconciliation_unavailable" }, retry ? {} : { recon_at: 1 });
      }
      return true;
    },
  };
}
