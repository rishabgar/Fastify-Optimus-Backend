const objectIdSchema = {
  type: "string",
  pattern: "^[0-9a-fA-F]{24}$",
};

const nullableString = {
  anyOf: [{ type: "string", minLength: 1 }, { type: "null" }],
};

const categoryProperties = {
  product_category_name: { type: "string", minLength: 1, maxLength: 150 },
  product_category_description: nullableString,
  product_category_image: nullableString,
  shop_type_ids: {
    type: "array",
    minItems: 1,
    uniqueItems: true,
    items: objectIdSchema,
  },
  sort_order: { type: "integer", minimum: 0 },
};

export const createCategorySchema = {
  type: "object",
  additionalProperties: false,
  required: ["product_category_name", "shop_type_ids"],
  properties: categoryProperties,
};

export const updateCategorySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    ...categoryProperties,
    is_active: { type: "boolean" },
  },
};

export const productCategoryParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["product_category_id"],
  properties: { product_category_id: objectIdSchema },
};

export const categoryScopeQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    shop_id: objectIdSchema,
    shop_type_id: objectIdSchema,
  },
  oneOf: [
    {
      required: ["shop_id"],
      properties: { shop_id: objectIdSchema },
      not: { required: ["shop_type_id"] },
    },
    {
      required: ["shop_type_id"],
      properties: { shop_type_id: objectIdSchema },
      not: { required: ["shop_id"] },
    },
  ],
};
