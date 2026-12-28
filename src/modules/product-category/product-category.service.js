import { HttpError } from "../../shared/http/http-error.js";
import { productCategoryRepository } from "./product-category.repository.js";

function categoryNotFoundError() {
  return new HttpError(404, "Product category not found", {
    field: "category_id",
  });
}

function duplicateNameError() {
  return new HttpError(409, "Product category name already exists", {
    field: "product_category_name",
  });
}

function unavailableResourceError(resource, field) {
  return new HttpError(404, `${resource} not found`, { field });
}

async function validateShopTypes(repository, shopTypeIds) {
  const uniqueShopTypeIds = [...new Set(shopTypeIds)];
  const availableCount = await repository.countAvailableShopTypes(
    uniqueShopTypeIds,
  );
  if (availableCount !== uniqueShopTypeIds.length) {
    throw new HttpError(400, "One or more shop types are unavailable", {
      field: "shop_type_ids",
    });
  }
}

function throwDuplicateKey(error) {
  if (error?.code === 11000) throw duplicateNameError();
  throw error;
}

async function listByShop(repository, shopId) {
  if (!(await repository.findAvailableShop(shopId))) {
    throw unavailableResourceError("Shop", "shop_id");
  }
  return repository.listByShop(shopId);
}

async function listByShopType(repository, shopTypeId) {
  if (!(await repository.findAvailableShopType(shopTypeId))) {
    throw unavailableResourceError("Shop type", "shop_type_id");
  }
  const categories = await repository.listByShopType(shopTypeId);
  return categories.map((category) => ({
    product_category_id: category._id,
    product_category_name: category.product_category_name,
    product_category_type: "common",
    product_category_image: category.product_category_image,
  }));
}

export function createProductCategoryService({
  repository = productCategoryRepository,
} = {}) {
  return {
    async create(input, adminId) {
      const name = input.product_category_name.trim();
      if (await repository.findByName(name)) throw duplicateNameError();
      await validateShopTypes(repository, input.shop_type_ids);

      try {
        const category = await repository.create({
          ...input,
          product_category_name: name,
          created_by: adminId,
        });
        const categoryData = category.toObject?.() ?? category;
        const {
          _id: productCategoryId,
          created_by,
          createdAt,
          updatedAt,
          ...publicCategoryData
        } = categoryData;
        return {
          ...publicCategoryData,
          product_category_id: productCategoryId,
        };
      } catch (error) {
        throwDuplicateKey(error);
      }
    },

    async update(categoryId, input, adminId) {
      const updates = { ...input, updated_by: adminId };
      if (input.product_category_name !== undefined) {
        updates.product_category_name = input.product_category_name.trim();
        if (
          await repository.findByName(
            updates.product_category_name,
            categoryId,
          )
        ) {
          throw duplicateNameError();
        }
      }
      if (input.shop_type_ids !== undefined) {
        await validateShopTypes(repository, input.shop_type_ids);
      }

      try {
        const category = await repository.update(categoryId, updates);
        if (!category) throw categoryNotFoundError();
        return category;
      } catch (error) {
        throwDuplicateKey(error);
      }
    },

    async remove(categoryId, adminId) {
      const category = await repository.findById(categoryId);
      if (!category) throw categoryNotFoundError();
      if (await repository.hasActiveProducts(categoryId)) {
        throw new HttpError(
          409,
          "Cannot delete a category referenced by active products",
          { field: "category_id" },
        );
      }

      return repository.softDelete(categoryId, adminId);
    },

    async listByShop(shopId) {
      return listByShop(repository, shopId);
    },

    async listByShopType(shopTypeId) {
      return listByShopType(repository, shopTypeId);
    },

    async listByScope({ shop_id: shopId, shop_type_id: shopTypeId }, sellerId) {
      if (shopId) return listByShop(repository, shopId);

      const categories = await listByShopType(repository, shopTypeId);
      if (!sellerId) return categories;

      const sellerCategoryIds = new Set(
        (await repository.listSellerCategoryIdsByShopType(sellerId, shopTypeId))
          .map((categoryId) => String(categoryId)),
      );
      return categories
        .map((category, index) => ({ category, index }))
        .sort((left, right) => {
          const leftAdded = sellerCategoryIds.has(String(left.category.product_category_id));
          const rightAdded = sellerCategoryIds.has(String(right.category.product_category_id));
          return Number(rightAdded) - Number(leftAdded) || left.index - right.index;
        })
        .map(({ category }) => category);
    },
  };
}
