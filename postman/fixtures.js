import { createAuthService } from "../src/modules/auth/auth.service.js";
import { createCartService } from "../src/modules/cart/cart.service.js";
import { createProductService } from "../src/modules/product/product.service.js";
import { createShopFavouriteService } from "../src/modules/shop-favourite/shop-favourite.service.js";
import { createShopTypeService } from "../src/modules/shop-type/shop-type.service.js";

const id = (value) => String(value).padStart(24, "0");
export const ids = Object.fromEntries([
  "user_id", "seller_id", "admin_id", "delivery_partner_id", "shop_id",
  "shop_type_id", "product_id", "master_product_id", "product_category_id",
  "seller_product_id", "variant_id", "order_id", "shop_order_id", "item_id",
  "coupon_id", "favourite_id", "payment_id", "refund_id",
].map((name, index) => [name, id(index + 1)]));
ids.seller_product_id = ids.product_id;

const location = { type: "Point", coordinates: [77.5946, 12.9716] };
const hours = { open: "09:00", close: "22:00" };
const address = {
  recipient_name: "Test Customer", phone: "+12025550111",
  address: "1 Test Avenue", coordinates: location.coordinates,
};
const bank = { account_number: "{{bankAccountNumber}}", account_holder: "Test Seller", ifsc: "TEST0000001" };
const kyc = { account_type: "INDIVIDUAL", pan: "{{testPan}}" };
const sellerVariant = { label: "1 kg", quantity_value: 1, quantity_unit: "kg", price: 100, mrp: 120, product_quantity: 10, available_quantity: 10 };
const login = { user_email: "{{adminEmail}}", password: "{{adminPassword}}" };
export const requestBodies = {
  "POST /auth/admin/signup": { ...login, first_name: "Test Admin" },
  "POST /auth/admin/login": login,
  "POST /auth/customer/signup": { user_phone_no: "{{customerPhone}}", first_name: address.recipient_name },
  "POST /auth/seller/signup": {
    idToken: "{{firebaseIdToken}}", user_email: "{{sellerEmail}}", first_name: "Test Seller",
    shop_name: "Test Grocery", shop_address: address.address, operating_hours: hours,
    shop_type_id: "{{shop_type_id}}", coordinates: location.coordinates,
  },
  "POST /auth/dev/token": { user_email: "{{sellerEmail}}" },
  "POST /auth/delivery-partner/signup": { idToken: "{{firebaseIdToken}}", first_name: "Test Rider", vehicle_type: "bike" },
  "POST /auth/delivery-partner/verify-phone": { idToken: "{{firebaseIdToken}}" },
  "PATCH /users/me": { first_name: address.recipient_name },
  "POST /shop-types": { shop_type_name: "Grocery", shop_type_image: "https://example.invalid/grocery.png" },
  "PATCH /shop/:shop_id": { is_closed: false },
  "POST /categories/create": { product_category_name: "Grains", shop_type_ids: ["{{shop_type_id}}"] },
  "PATCH /categories/update/:product_category_id": { sort_order: 1 },
  "POST /product/admin/create": {
    product_name: "Rice", brand_name: "Example Foods", product_category_id: "{{product_category_id}}",
    variants: [{ label: "1 kg", quantity_value: 1, quantity_unit: "kg" }],
  },
  "POST /product/seller/create": {
    shop_id: "{{shop_id}}", product_type: "individual", product_name: "Rice", brand_name: "Example Foods",
    product_category_id: "{{product_category_id}}", variants: [sellerVariant],
  },
  "PATCH /product": { product_id: "{{product_id}}", product_name: "Basmati Rice" },
  "POST /shopFavourites/:shop_id": { note: "Weekend groceries" },
  "PATCH /shopFavourites/:favourite_id": { note: "Weekly groceries" },
  "POST /cart": { seller_product_id: "{{seller_product_id}}", variant_id: "{{variant_id}}", quantity: 1 },
  "PATCH /cart": { seller_product_id: "{{seller_product_id}}", variant_id: "{{variant_id}}", quantity: 2 },
  "POST /admin/coupons": { code: "POSTMAN-QA", type: "percentage", value: 10, min_order_value: 100 },
  "PATCH /admin/coupons/:coupon_id": { value: 15 },
  "PATCH /admin/coupons/:coupon_id/status": { is_active: true },
  "POST /orders": { address, payment_method: "cod" },
  "PATCH /orders/:order_id/cancel": { reason: "Customer requested cancellation" },
  "PATCH /orders/:order_id/shop-orders/:shop_order_id/reject": { reason: "Item unavailable" },
  "PATCH /orders/:order_id/delivery/earning": { earning_amount: 25 },
  "PATCH /orders/:order_id/shop-orders/:shop_order_id/pickup": { otp: "{{pickupOtp}}" },
  "PATCH /orders/:order_id/delivery/customer-otp": { otp: "{{customerOtp}}" },
  "POST /payments/admin/orders/:order_id/refunds": {
    reason: "Item returned", scope: "items", items: [{ shop_order_id: "{{shop_order_id}}", item_id: "{{item_id}}", quantity: 1 }],
  },
  "POST /payments/cashfree/webhook": { type: "POSTMAN_TEST_EVENT" },
  "POST /uploads/presigned-url": { content_type: "image/png" },
  "POST /seller/payment-account": { firebase_id_token: "{{firebaseIdToken}}", name: "Test Seller", bank, kyc_details: kyc },
  "PATCH /seller/payment-account": { firebase_id_token: "{{firebaseIdToken}}", bank },
  "POST /seller/payment-account/documents": { firebase_id_token: "{{firebaseIdToken}}", doc_type: "PAN", file_base64: "{{documentBase64}}" },
};

const customer = { user_id: ids.user_id, first_name: address.recipient_name, user_type: "customer" };
const seller = { user_id: ids.seller_id, role: "seller", shop_id: ids.shop_id };
const shop = {
  shop_id: ids.shop_id, shop_name: "Test Grocery", shop_address: address.address, shop_type_id: ids.shop_type_id,
  is_closed: false, operating_hours: hours, seller_location: location,
};
const category = { product_category_id: ids.product_category_id, product_category_name: "Grains", product_category_type: "common" };
const coupon = { _id: ids.coupon_id, code: "POSTMAN-QA", type: "percentage", value: 10, min_order_value: 100, is_active: true, is_deleted: false, assigned_count: 0 };
const favourite = { user_id: ids.user_id, shop_id: ids.shop_id };
const shopType = { _id: ids.shop_type_id, shop_type_name: "Grocery", shop_type_image: "https://example.invalid/grocery.png" };
const page = (items = []) => ({ items, pagination: { page: 1, limit: 20, total: items.length, total_pages: items.length ? 1 : 0 } });
const pricing = { items_total_original: 100, items_total: 100, delivery_fee: 0, coupon_discount: 0, platform_coupon_cost: 0, payable_amount: 100 };
const shopOrder = (status) => ({
  shop_order_id: ids.shop_order_id, shop_id: ids.shop_id, status,
  shop: { shop_name: shop.shop_name, shop_address: shop.shop_address, location },
  items: [{
    seller_product_id: ids.seller_product_id, variant_id: ids.variant_id, product_type: "individual",
    product_name: "Rice", variant_label: "1 kg", unit_price: 100, mrp: 120, quantity: 1, line_total: 100,
  }],
  items_total: 100, timeline: [{ status, at: "2026-01-01T00:00:00.000Z" }],
});
const order = (status, shopStatus = status) => ({
  order_id: ids.order_id, order_number: "QA-ORDER-001", status,
  delivery_address: { recipient_name: address.recipient_name, phone: address.phone, address: address.address, location },
  shop_orders: [shopOrder(shopStatus)], pricing, payment_method: "cod",
  payment_status: status === "delivered" ? "paid" : "pending",
});
const sellerOrder = (shopStatus, { forDetail = false } = {}) => {
  const status = shopStatus === "rejected" ? "cancelled" : shopStatus;
  const { order_id, order_number, delivery_address, payment_method, payment_status } = order(status);
  const shopData = {
    ...shopOrder(shopStatus),
    ...(!forDetail && { commission_pct: 10, commission_amount: 10 }),
    seller_earning: 90,
  };
  if (shopStatus === "packed") shopData.pickup_otp = otp();
  return {
    order_id, order_number, status,
    ...(forDetail ? { payment_method } : { customer: { name: address.recipient_name, phone: address.phone }, delivery_address }),
    payment_status, shop_orders: [shopData],
  };
};
const deliveryOrder = (status) => {
  const { pricing: ignored, ...data } = order(status);
  return { ...data, customer: { name: address.recipient_name, phone: address.phone }, payable_amount: pricing.payable_amount };
};
const otp = () => ({ code: "123456", generated_at: "2026-01-01T00:00:00.000Z", expires_at: "2026-01-01T00:05:00.000Z" });
const refund = { refund_id: ids.refund_id, order_id: ids.order_id, status: "pending", amount_paise: 10000, delivery_fee_refund_paise: 0 };
const account = { cashfree_vendor_id: "qa_vendor", status: "ACTIVE", bank_account_last_four: "6789", settlement_schedule_id: 1 };
const productDetail = {
  product_id: ids.product_id, product_name: "Rice", brand_name: "Example Foods", product_type: "individual",
  product_category_id: ids.product_category_id, shop_id: ids.shop_id, shop_type_id: ids.shop_type_id, product_images: [],
  shop: { shop_name: shop.shop_name, shop_image: null, is_closed: shop.is_closed },
  variants: [{
    product_variant_id: ids.variant_id, label: "1 kg", quantity_value: 1, quantity_unit: "kg",
    normalized_value: 1000, normalized_unit: "g", sku: "SP-QA-RICE", price: 100, mrp: 120,
    available_quantity: 10, in_stock: true,
  }],
};

export function fixtureServices(webhook) {
  let isFavourited = false;
  let createdShopType;
  const cartItem = {
    seller_product_id: ids.seller_product_id, shop_id: ids.shop_id, product_category_id: ids.product_category_id,
    variant_id: ids.variant_id, available_quantity: 10,
  };
  const cart = { _id: id(50), user_id: ids.user_id, items: [{ ...cartItem, quantity: 1 }] };
  const auth = createAuthService({
    repository: { findAdminByEmail: () => ({ id: ids.admin_id, user_type: "admin", password: "unused fixture hash" }) },
    comparePassword: (input) => input === "QA-only-password-123",
  });
  const catalogue = createProductService({
    repository: { getPublicDetail: (productId) => productId === ids.product_id ? productDetail : null },
  });
  return {
    authService: {
      registerAdmin: (input) => ({ id: ids.admin_id, user_email: input.user_email, first_name: input.first_name, user_type: "admin" }),
      loginAdmin: auth.loginAdmin,
      registerSeller: () => ({ seller_id: ids.seller_id, shop_id: ids.shop_id }),
      registerCustomer: ({ first_name }) => ({ id: ids.user_id, first_name }),
      getDevelopmentTokenClaims: () => seller,
      verifyDeliveryPartnerPhone: () => "+12025550113",
      registerDeliveryPartner: ({ first_name, vehicle_type }) => ({
        id: ids.delivery_partner_id, user_phone_no: "+12025550113", first_name, vehicle_type, user_type: "delivery_partner",
      }),
    },
    userService: { updateProfile() {}, getProfile: () => customer, softDelete: () => ({ user_id: ids.user_id, is_deleted: true }) },
    shopService: { update() {}, listNearby: () => [], getCustomerDetail: () => shop, getDetails: () => shop },
    shopTypeService: createShopTypeService({ repository: {
      findByName: (name) => name === createdShopType?.shop_type_name ? createdShopType : null,
      create: (input) => { createdShopType = { _id: ids.shop_type_id, ...input }; return createdShopType; },
      listPublic: () => [shopType],
    } }),
    productCategoryService: {
      create: () => ({ ...category, shop_type_ids: [ids.shop_type_id] }),
      update: () => ({ _id: ids.product_category_id, product_category_name: "Grains", sort_order: 1 }),
      remove: () => ({ _id: ids.product_category_id, is_active: false, is_deleted: true }),
      listByScope: (query) => query.shop_type_id ? [category] : [{ _id: ids.product_category_id, product_category_name: "Grains", sort_order: 0 }],
    },
    productService: {
      create: () => ({ product_id: ids.master_product_id }), getDetail: catalogue.getDetail,
      listSummaryByShop: () => page(), listSummaryByShopAndCategory: () => page(),
      listByShop: () => page(), listByShopAndCategory: () => [], listNearby: () => [],
    },
    sellerProductService: {
      createSellerProduct: (input) => ({
        ...input, _id: ids.product_id, seller_id: ids.seller_id, is_active: true, is_deleted: false,
        variants: [{ ...input.variants[0], _id: ids.variant_id, seller_sku: "SP-QA-RICE", normalized_value: 1000, normalized_unit: "g", reserved_quantity: 0, is_active: true }],
      }),
      updateSellerProduct() {}, deleteSellerProduct() {}, listAvailableMasterProducts: () => page(),
    },
    shopFavouriteService: createShopFavouriteService({ repository: {
      findAvailableCustomer: () => customer, findAvailableShop: (shopId) => shopId === ids.shop_id ? shop : null,
      findByUserAndShop: () => isFavourited ? favourite : null,
      create: () => { isFavourited = true; return favourite; },
      listForUser: () => [],
      removeOwned: (_user, favouriteId) => favouriteId === ids.favourite_id ? favourite : null,
      updateOwnedNote: (_user, favouriteId, note) => favouriteId === ids.favourite_id ? { _id: favouriteId, ...favourite, note } : null,
    } }),
    cartService: createCartService({ repository: {
      findSellableItem: (productId, variantId) => productId === ids.seller_product_id && variantId === ids.variant_id ? cartItem : null,
      findByUserId: () => cart, updateItem: () => cart, removeItem: () => ({ ...cart, items: [] }), getItemsByUserId: () => [],
    } }),
    couponCampaignService: {
      create: () => coupon, list: () => page([coupon]), getById: () => coupon,
      update: (_id, body) => ({ ...coupon, ...body }), setActive: (_id, is_active) => ({ ...coupon, is_active }),
      remove: () => ({ ...coupon, is_active: false, is_deleted: true }),
    },
    couponRedemptionService: { listForUser: () => [] },
    orderService: {
      place: () => order("processing"),
      preview: () => ({ shops: [{ shop_id: shop.shop_id, items: shopOrder("processing").items, items_total: 100 }], items_total: 100, delivery_fee: 0, coupon_discount: 0, payable_amount: 100 }),
      listCustomer: () => page([order("processing")]), listHistory: () => page(),
      customerDetail: () => order("processing"), cancel: () => order("cancelled"),
      sellerDetail: () => sellerOrder("packed", { forDetail: true }),
      listSeller: (_seller, query) => ({
        items: [{
          order_id: ids.order_id,
          payment_method: "cod",
          payment_status: query.status === "delivered" ? "paid" : "pending",
          shop_orders: [{
            shop_order_id: ids.shop_order_id,
            status: { delivered: "delivered", rejected_cancelled: "rejected" }[query.status] ?? "processing",
            items: [{
              seller_product_id: ids.seller_product_id, variant_id: ids.variant_id, product_name: "Rice",
              variant_label: "1 kg", quantity: 1, unit_price: 100, line_total: 100,
            }],
          }],
        }],
        pagination: { page: query.page, limit: query.limit, total: 1, total_pages: 1 },
      }),
      sellerSummary: () => ({
        income: { today: 90, month: 450, week: 180, year: 3600 },
        active_order_count: 2, delivered_order_count: 17, rejected_cancelled_order_count: 3,
        monthly_order_count: 9, total_order_count: 22,
      }),
      sellerTransition: (_seller, _params, status) => sellerOrder(status),
      refreshPickupOtp: () => ({ pickup_otp: otp() }), refreshCustomerOtp: () => ({ customer_otp: otp() }),
      availableTasks: () => page(), myTasks: () => page(),
      deliveryEarningsByDate: (_partner, { page, limit }) => ({
        items: [{ order_id: ids.order_id, amount: 30 }],
        pagination: { page, limit, total: 1, total_pages: 1 },
        total: 30,
      }),
      acceptTask: () => deliveryOrder("packed"),
      verifyPickup: () => deliveryOrder("out_for_delivery"), verifyCustomerOtp: () => deliveryOrder("out_for_delivery"),
      setDeliveryEarning: (_id, earning_amount) => ({ order_id: ids.order_id, earning_amount }),
      completeDelivery: () => deliveryOrder("delivered"),
    },
    paymentService: {
      status: () => ({ order_status: "out_for_delivery", payment_method: "online", payment_status: "pending" }),
      createOnlineLink: () => ({ payment_id: ids.payment_id, gateway_order_id: "12345", payment_session_id: "<sandbox payment session>", expires_at: "2026-01-01T00:05:00.000Z", cashfree_mode: "sandbox" }),
      confirmCash: () => ({ _id: ids.payment_id, order_id: ids.order_id, method: "cod", amount: 100, currency: "INR", status: "paid", paid_via: "delivery_partner_cash", paid_at: "2026-01-01T00:00:00.000Z" }),
      createAdminRefund: () => refund, getAdminRefund: () => refund, handleCashfreeWebhook: webhook,
    },
    uploadService: { createPresignedUrl: () => ({ object_path: "uploads/example.png", upload_url: "https://example.invalid/fixture-upload" }) },
  };
}

export const sellerPaymentServices = {
  account: { get: () => account, register: () => account, update: () => account, uploadDocument: () => ({ doc_type: "PAN", status: "PENDING" }) },
  settlements: { listSettlements: () => [], listObligations: () => [] },
};
