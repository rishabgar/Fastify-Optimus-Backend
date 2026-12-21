import { HttpError } from "../../shared/http/http-error.js";
import { sellerSettlementRepository } from "./seller-settlement.repository.js";

const eventStatuses = new Map([
  ["VENDOR_SETTLEMENT_CREATED", "INITIATED"],
  ["VENDOR_SETTLEMENT_INITIATED", "INITIATED"],
  ["VENDOR_SETTLEMENT_FAILED", "FAILED"],
  ["VENDOR_SETTLEMENT_SUCCESS", "SUCCESS"],
  ["VENDOR_SETTLEMENT_REVERSED", "REVERSED"],
]);

function paise(amount) {
  const result = Math.round(amount * 100);
  if (typeof amount !== "number" || !Number.isSafeInteger(result) || result / 100 !== amount) {
    throw new HttpError(400, "Invalid settlement amount");
  }
  return result;
}

export function deliveredSellerObligations(order, funding) {
  const source = order.payment_status === "not_required" ? "zero_payable" : order.payment_method;
  const shares = new Map((funding?.sellers ?? []).flatMap((seller) => seller.shops.map((shop) => [String(shop.shop_order_id), shop])));
  return order.shop_orders.filter((shop) => shop.status === "delivered").map((shop) => {
    const amount = paise(shop.seller_earning);
    const share = shares.get(String(shop._id));
    const amounts = source === "zero_payable" ? { customer_funded_paise: 0, platform_funded_paise: amount }
      : share ? { customer_funded_paise: share.customer_funded_paise, platform_funded_paise: share.platform_funded_paise } : undefined;
    if (share && (share.earning_paise !== amount || share.customer_funded_paise + share.platform_funded_paise !== amount)) {
      throw new HttpError(409, "Seller funding does not match the delivered order");
    }
    return {
      order_id: order._id,
      shop_order_id: shop._id,
      seller_id: shop.seller_id,
      amount_paise: amount,
      ...amounts,
      source,
      funding_status: source === "online" ? (share ? "allocated" : "pending_allocation") : "pending_funding",
      delivered_at: order.delivery.delivered_at,
    };
  });
}

function parseDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

export function createSellerSettlementService({ environment, findByVendor, readCapturedFunding, queueSplit, listRefundAdjustments, repository = sellerSettlementRepository }) {
  return {
    async recordDelivery(order, session) {
      const payment = await readCapturedFunding?.(order, session);
      await repository.recordObligations(deliveredSellerObligations(order, payment?.seller_funding), session);
      if (queueSplit) await queueSplit(order, payment, session);
    },

    async listObligations(sellerId, { page = 1, limit = 20 } = {}) {
      const rows = await repository.listObligations(sellerId, (page - 1) * limit, limit);
      const adjustments = rows.length && listRefundAdjustments ? await listRefundAdjustments(sellerId, rows.map(({ order_id }) => order_id)) : [];
      const byShop = new Map(adjustments.map((adjustment) => [String(adjustment._id), adjustment]));
      return rows.map((row) => {
        const adjustment = byShop.get(String(row.shop_order_id));
        const reversal = adjustment?.reversal ?? 0;
        const net = row.amount_paise - reversal;
        return {
          ...row,
          refund_adjustment_paise: reversal,
          outstanding_paise: Math.max(0, net - row.settled_paise),
          ...(row.platform_funded_paise == null ? {} : {
            platform_funding_pending_paise: Math.max(0, row.platform_funded_paise - (adjustment?.platform_reversal ?? 0)),
          }),
        };
      });
    },

    listSettlements(sellerId, { page = 1, limit = 20 } = {}) {
      return repository.listSettlements(sellerId, environment, (page - 1) * limit, limit);
    },

    async applyProviderEvent(event) {
      const status = eventStatuses.get(event?.type);
      if (!status) return { ignored: true };
      const settlement = event.data?.settlement;
      const id = settlement?.settlement_id;
      const vendorId = settlement?.vendor_id;
      const eventAt = parseDate(event.event_time);
      const providerStatus = settlement?.status === "CREATED" ? "INITIATED" : settlement?.status;
      if (!eventAt || providerStatus !== status
        || !((typeof id === "string" && /^\d{1,32}$/.test(id)) || (Number.isSafeInteger(id) && id > 0))
        || typeof vendorId !== "string" || !/^[A-Za-z0-9_]{1,100}$/.test(vendorId)) {
        throw new HttpError(400, "Invalid vendor settlement webhook");
      }
      const account = await findByVendor(vendorId);
      if (!account) return { ignored: true };
      const initiatedAt = parseDate(settlement.settlement_initiated_on);
      const settledAt = parseDate(settlement.settled_on);
      const utr = typeof settlement.utr === "string" && /^[A-Za-z0-9-]{1,64}$/.test(settlement.utr) ? settlement.utr : undefined;
      const net = settlement.amount_settled;
      if (status === "SUCCESS" && (!settledAt || net == null || net < 0)) {
        throw new HttpError(400, "Vendor settlement success requires a settled amount and date");
      }
      const applied = await repository.storeSettlement({
        seller_id: account.seller_id,
        environment,
        cashfree_vendor_id: vendorId,
        cashfree_settlement_id: String(id),
        status,
        event_at: eventAt,
        ...(initiatedAt ? { initiated_at: initiatedAt } : {}),
        ...(status === "SUCCESS" ? { settled_at: settledAt, net_paise: paise(net), recon_at: new Date(Date.now() + 15 * 60_000) } : {}),
        ...(utr ? { utr } : {}),
        ...(settlement.vendor_transaction_amount == null ? {} : { gross_paise: paise(settlement.vendor_transaction_amount) }),
        ...(settlement.adjustment == null ? {} : { adjustment_paise: paise(settlement.adjustment) }),
        ...(settlement.service_charge == null ? {} : { charges_paise: paise(settlement.service_charge) }),
        ...(settlement.service_tax == null ? {} : { tax_paise: paise(settlement.service_tax) }),
      });
      return { ignored: !applied };
    },
  };
}
