import { Types } from "mongoose";
import orderModel from "./order.model.js";
import orderHistoryModel from "./order-history.model.js";
import { activeShopOrderStatuses, sellerOrderStatusFilters } from "./order.logic.js";

export async function findSellerOrderById(sellerId, orderId) {
  const filter = { _id: orderId, "shop_orders.seller_id": sellerId };
  const fields = "order_number status payment_method payment_status shop_orders";
  return await orderModel.findOne(filter).select(fields).lean()
    ?? orderHistoryModel.findOne(filter).select(fields).lean();
}

export async function listSellerOrders(sellerId, { skip, limit }, status) {
  const seller = new Types.ObjectId(sellerId);
  const statuses = sellerOrderStatusFilters[status];
  const filter = statuses
    ? { shop_orders: { $elemMatch: { seller_id: seller, status: { $in: statuses } } } }
    : { "shop_orders.seller_id": seller };
  const shopConditions = [{ $eq: ["$$shop.seller_id", seller] }];
  if (statuses) shopConditions.push({ $in: ["$$shop.status", statuses] });

  const sort = status ? { createdAt: -1, _id: -1 } : { createdAt: -1 };
  const pipeline = [{ $match: filter }];
  const includeHistory = statuses && status !== "active";
  if (status === "active") {
    pipeline.push({
      $set: {
        hasProcessingShop: {
          $anyElementTrue: [{
            $map: {
              input: "$shop_orders",
              as: "shop",
              in: { $and: [
                { $eq: ["$$shop.seller_id", seller] },
                { $eq: ["$$shop.status", "processing"] },
              ] },
            },
          }],
        },
      },
    });
  }
  if (includeHistory) {
    pipeline.push({ $unionWith: { coll: orderHistoryModel.collection.name, pipeline: [{ $match: filter }] } });
  }

  const ordersQuery = orderModel.aggregate([
    ...pipeline,
    { $sort: status === "active" ? { hasProcessingShop: -1, ...sort } : sort },
    { $skip: skip },
    { $limit: limit },
    {
      $project: {
        _id: 0,
        order_id: "$_id",
        payment_method: 1,
        payment_status: 1,
        shop_orders: {
          $map: {
            input: { $filter: { input: "$shop_orders", as: "shop", cond: { $and: shopConditions } } },
            as: "shop",
            in: {
              shop_order_id: "$$shop._id",
              status: "$$shop.status",
              items: {
                $map: {
                  input: "$$shop.items",
                  as: "item",
                  in: {
                    seller_product_id: "$$item.seller_product_id",
                    variant_id: "$$item.variant_id",
                    product_name: "$$item.product_name",
                    variant_label: "$$item.variant_label",
                    image_url: { $ifNull: ["$$item.image_url", "$$REMOVE"] },
                    seller_sku: { $ifNull: ["$$item.seller_sku", "$$REMOVE"] },
                    quantity: "$$item.quantity",
                    unit_price: "$$item.unit_price",
                    line_total: "$$item.line_total",
                  },
                },
              },
            },
          },
        },
      },
    },
  ]);

  if (!includeHistory) return Promise.all([ordersQuery, orderModel.countDocuments(filter)]);

  const count = [{ $match: filter }, { $count: "total" }];
  const [orders, [totals]] = await Promise.all([
    ordersQuery.readConcern("snapshot"),
    orderModel.aggregate([
      ...count,
      { $unionWith: { coll: orderHistoryModel.collection.name, pipeline: count } },
      { $group: { _id: null, total: { $sum: "$total" } } },
    ]).readConcern("snapshot"),
  ]);
  return [orders, totals?.total ?? 0];
}

export async function getSellerSummaryTotals(sellerId, periodStarts, now) {
  const seller = new Types.ObjectId(sellerId);
  const sellerFilter = { $match: { "shop_orders.seller_id": seller } };
  const sellerShopOrders = [sellerFilter, { $unwind: "$shop_orders" }, sellerFilter];
  const countStatuses = (statuses) => ({
    $sum: { $cond: [{ $in: ["$shop_status", statuses] }, 1, 0] },
  });
  const incomeTotals = Object.fromEntries(Object.entries(periodStarts).map(([period, start]) => [
    period,
    { $sum: { $cond: [{ $gte: ["$income_at", start] }, "$earning", 0] } },
  ]));

  const [totals] = await orderModel.aggregate([
    ...sellerShopOrders,
    { $project: { _id: 0, createdAt: 1, shop_status: "$shop_orders.status" } },
    {
      $unionWith: {
        coll: orderHistoryModel.collection.name,
        pipeline: [
          ...sellerShopOrders,
          {
            $project: {
              _id: 0,
              createdAt: 1,
              shop_status: "$shop_orders.status",
              earning: "$shop_orders.seller_earning",
              income_at: {
                $cond: [
                  { $and: [
                    { $eq: ["$status", "delivered"] },
                    { $eq: ["$shop_orders.status", "delivered"] },
                    { $in: ["$payment_status", ["paid", "not_required"]] },
                    { $lte: ["$delivery.delivered_at", now] },
                  ] },
                  "$delivery.delivered_at",
                  null,
                ],
              },
            },
          },
        ],
      },
    },
    {
      $group: {
        _id: null,
        active_order_count: countStatuses(activeShopOrderStatuses),
        delivered_order_count: countStatuses(["delivered"]),
        rejected_cancelled_order_count: countStatuses(["rejected", "cancelled"]),
        monthly_order_count: {
          $sum: {
            $cond: [
              { $and: [
                { $gte: ["$createdAt", periodStarts.month] },
                { $lte: ["$createdAt", now] },
              ] },
              1,
              0,
            ],
          },
        },
        total_order_count: { $sum: 1 },
        ...incomeTotals,
      },
    },
  ]).readConcern("snapshot");
  return totals ?? {};
}
