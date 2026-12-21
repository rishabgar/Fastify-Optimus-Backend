import { HttpError } from "../../shared/http/http-error.js";
import sellerProductModel from "../seller-product/seller-product.model.js";

export async function reserveInventory(item, session) {
  const result = await sellerProductModel.updateOne(
    {
      _id: item.seller_product_id,
      is_active: true,
      is_deleted: false,
      variants: { $elemMatch: { _id: item.variant_id, is_active: true, available_quantity: { $gte: item.quantity } } },
    },
    { $inc: { "variants.$.available_quantity": -item.quantity, "variants.$.reserved_quantity": item.quantity } },
    { session },
  );
  if (result.modifiedCount !== 1) throw new HttpError(409, "Inventory changed during checkout");
}

export async function releaseInventory(item, session) {
  const result = await sellerProductModel.updateOne(
    { _id: item.seller_product_id, variants: { $elemMatch: { _id: item.variant_id, reserved_quantity: { $gte: item.quantity } } } },
    { $inc: { "variants.$.available_quantity": item.quantity, "variants.$.reserved_quantity": -item.quantity } },
    { session },
  );
  if (result.modifiedCount !== 1) throw new HttpError(409, "Inventory changed during cancellation");
}

export async function consumeInventory(item, session) {
  const result = await sellerProductModel.updateOne(
    { _id: item.seller_product_id, variants: { $elemMatch: { _id: item.variant_id, reserved_quantity: { $gte: item.quantity }, product_quantity: { $gte: item.quantity } } } },
    { $inc: { "variants.$.reserved_quantity": -item.quantity, "variants.$.product_quantity": -item.quantity } },
    { session },
  );
  if (result.modifiedCount !== 1) throw new HttpError(409, "Inventory changed during delivery");
}
