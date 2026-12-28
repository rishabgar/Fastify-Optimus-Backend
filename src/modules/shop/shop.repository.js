import shopTypeModel from "../shop-type/shop-type.model.js";
import { Types } from "mongoose";
import shopModel from "./shop.model.js";

const SELLER_FIELDS = [
  "_id",
  "shop_name",
  "shop_address",
  "shop_image",
  "seller_id",
  "is_closed",
  "is_active",
  "is_deleted",
  "operating_hours",
  "gst_number",
  "shop_type_id",
  "seller_location",
  "createdAt",
  "updatedAt",
].join(" ");

const SELLER_DETAIL_FIELDS = [
  "_id",
  "shop_name",
  "shop_address",
  "shop_image",
  "shop_type_id",
  "is_closed",
  "operating_hours",
  "seller_location",
].join(" ");

const CUSTOMER_DETAIL_PROJECT = {
  _id: 1,
  shop_name: 1,
  shop_address: 1,
  shop_image: 1,
  shop_type_id: 1,
  is_closed: 1,
  operating_hours: 1,
  seller_location: 1,
  shop_type_name: { $arrayElemAt: ["$shop_type.shop_type_name", 0] },
};

const NEARBY_PROJECT = {
  _id: 1,
  shop_name: 1,
  shop_address: 1,
  shop_image: 1,
  seller_id: 1,
  is_closed: 1,
  operating_hours: 1,
  shop_type_id: 1,
  distance: 1,
  shop_type_name: { $arrayElemAt: ["$shop_type.shop_type_name", 0] },
};

function shopTypeLookup() {
  return {
    $lookup: {
      from: shopTypeModel.collection.name,
      localField: "shop_type_id",
      foreignField: "_id",
      pipeline: [
        { $match: { is_active: true, is_deleted: { $ne: true } } },
        { $project: { _id: 1, shop_type_name: 1 } },
      ],
      as: "shop_type",
    },
  };
}

export const shopRepository = {
  findActiveShopType(shopTypeId) {
    return shopTypeModel
      .findOne({
        _id: shopTypeId,
        is_active: true,
        is_deleted: false,
      })
      .select("_id shop_type_name")
      .lean();
  },

  findOwned(shopId, sellerId) {
    return shopModel
      .findOne({
        _id: shopId,
        seller_id: sellerId,
        is_deleted: false,
      })
      .select(SELLER_FIELDS)
      .lean();
  },

  findOwnedDetail(shopId, sellerId) {
    return shopModel
      .findOne({
        _id: shopId,
        seller_id: sellerId,
        is_deleted: false,
      })
      .select(SELLER_DETAIL_FIELDS)
      .lean();
  },

  findDetail(shopId) {
    return shopModel
      .findOne({ _id: shopId, is_deleted: false })
      .select(SELLER_DETAIL_FIELDS)
      .lean();
  },

  async findCustomerDetail(shopId) {
    const [shop] = await shopModel.aggregate([
      {
        $match: {
          _id: new Types.ObjectId(shopId),
          is_active: true,
          is_deleted: false,
        },
      },
      shopTypeLookup(),
      { $match: { "shop_type.0": { $exists: true } } },
      { $project: CUSTOMER_DETAIL_PROJECT },
    ]);
    return shop ?? null;
  },

  async listAllDetails({ skip, limit }) {
    const filter = { is_deleted: false };
    const [items, total] = await Promise.all([
      shopModel
        .find(filter)
        .select(SELLER_DETAIL_FIELDS)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      shopModel.countDocuments(filter),
    ]);
    return { items, total };
  },

  updateOwned(shopId, sellerId, updates) {
    return shopModel
      .findOneAndUpdate(
        { _id: shopId, seller_id: sellerId, is_deleted: false },
        { $set: updates },
        { returnDocument: "after", runValidators: true },
      )
      .select(SELLER_FIELDS)
      .lean();
  },

  listNearby({ coordinates, maxDistance, match }) {
    return shopModel.aggregate([
      {
        $geoNear: {
          near: { type: "Point", coordinates },
          distanceField: "distance",
          maxDistance,
          spherical: true,
          query: match,
        },
      },
      shopTypeLookup(),
      { $match: { "shop_type.0": { $exists: true } } },
      { $project: NEARBY_PROJECT },
    ]);
  },
};
