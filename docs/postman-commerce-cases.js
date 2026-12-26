const actors = [1, 2, 3];
const coords = [77, 28];
const address = { recipient_name: "Commerce Customer", phone: "9000010201", address: "Commerce fixture address", coordinates: coords };
const shopType = "{{commerce_shop_type}}";
const category = "{{commerce_category}}";
const seller = (n) => `commerce_seller_${n}`;
const customer = (n) => `commerce_customer_${n}`;
const shop = (n) => `{{commerce_shop_${n}}}`;
const phone = (n) => `+91900001010${n}`;
const customerEmail = (n) => `commerce-customer-${n}@example.test`;
const key = (n) => `806af932-53d5-443e-bb9f-67bde1d0000${n}`;
const orders = "/orders";

const script = (listen, source) => ({ listen, script: { type: "text/javascript", exec: source.trim().split("\n") } });
const expect = (name, expression) => `pm.test(${JSON.stringify(name)}, () => { ${expression} });`;
const save = (name, expression) => `if (p.status === 'success') pm.environment.set(${JSON.stringify(name)}, ${expression});`;
const read = (name) => `pm.environment.get(${JSON.stringify(name)})`;

export function commerceRequest(name, method, path, role, codes, { body, headers = {}, check = "", before } = {}) {
  const accepted = Array.isArray(codes) ? codes : [codes];
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const header = Object.entries({
    ...(role ? { Authorization: `Bearer {{${role}_token}}` } : {}),
    ...(raw !== undefined ? { "Content-Type": "application/json" } : {}), ...headers,
  }).map(([key, value]) => ({ key, value }));
  return { name, request: { method, url: `{{base_url}}${path}`, header,
    ...(raw !== undefined ? { body: { mode: "raw", raw } } : {}),
  }, event: [
    ...(before ? [script("prerequest", before)] : []),
    script("test", `const p = pm.response.json(); const d = p.data;
${expect(`HTTP ${accepted.join(" or ")}`, `pm.expect(${JSON.stringify(accepted)}).to.include(pm.response.code);`)}
${expect("Response envelope", "pm.expect(p).to.have.all.keys('status','message','data'); pm.expect(p.message).to.be.a('string').and.not.empty; pm.expect(p.status).to.eql(pm.response.code < 400 ? 'success' : 'fail'); if (pm.response.code >= 400) pm.expect(d).to.equal(null);")}
${check}`),
  ] };
}

const get = (name, path, role, code = 200, check) => commerceRequest(name, "GET", path, role, code, { check });
const post = (name, path, role, code, body, check, headers) => commerceRequest(name, "POST", path, role, code, { body, check, headers });
const patch = (name, path, role, code, body, check, headers) => commerceRequest(name, "PATCH", path, role, code, { body, check, headers });
const del = (name, path, role, code = 200) => commerceRequest(name, "DELETE", path, role, code);

export function commerceCollection(name, item) {
  return { info: { name, schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" }, item };
}

function makeShop(n, type = shopType) {
  return { shop_name: `Commerce Shop ${n}`, shop_address: `Fixture shop ${n}`,
    operating_hours: { open: "09:00", close: "20:00" }, shop_type_id: type };
}

function itemFixture(id, n, quantity, price) {
  return post(`Create ${id} at seller ${n}`, "/product/seller/create", seller(n), 201, {
    product_type: "individual", shop_id: shop(n), product_category_id: category, product_name: `Commerce ${id}`,
    brand_name: "Fixture Brand", variants: [{ label: "1 kg", quantity_value: 1, quantity_unit: "kg",
      price, product_quantity: quantity, available_quantity: quantity }],
  }, `${save(`${id}_product`, "d._id || d.id || d.seller_product_id")}
${save(`${id}_variant`, "d.variants[0]._id || d.variants[0].variant_id || d.variants[0].id")}`);
}

function cartItem(id) { return { seller_product_id: `{{${id}_product}}`, variant_id: `{{${id}_variant}}` }; }

export function commerceSetup() {
  const adminAccount = { user_email: "commerce-admin@example.test", password: "fixture-local-only-32791" };
  return commerceCollection("Commerce API setup and catalogue", [
    { name: "Accounts, shop type, and catalogue", item: [
      post("Register administrator", "/auth/admin/signup", null, 201, { ...adminAccount, first_name: "Commerce Administrator" }),
      post("Login administrator", "/auth/admin/login", null, 200, adminAccount, save("commerce_admin_token", "d.token")),
      post("Create shop type", "/shop-types", "commerce_admin", 201,
        { shop_type_name: "Commerce Groceries", shop_type_image: "https://example.test/shop.png" }, save("commerce_shop_type", "d._id || d.id || d.shop_type_id")),
      get("Read public shop types", "/shop-types"),
      post("Create product category", "/categories/create", "commerce_admin", 200,
        { product_category_name: "Commerce Pantry", shop_type_ids: [shopType] }, save("commerce_category", "d.product_category_id || d._id || d.id")),
      ...actors.flatMap((n) => [
        post(`Register seller ${n} and first shop`, "/auth/seller/signup", null, 201, {
          ...makeShop(n), coordinates: coords, user_phone_no: phone(n), user_email: `commerce-seller-${n}@example.test`, first_name: `Seller ${n}`,
        }, `${save(`${seller(n)}_token`, "d.token")}\n${save(`${seller(n)}_id`, "d.seller_id")}\n${save(`commerce_shop_${n}`, "d.shop_id")}`),
        post(`Register customer ${n}`, "/auth/customer/signup", null, 201, {
          first_name: `Customer ${n}`, user_phone_no: `+91900001020${n}`, ...(n !== 3 ? { user_email: customerEmail(n) } : {}),
        }, `${save(`${customer(n)}_token`, "d.token")}\n${save(`${customer(n)}_id`, "d.user_id")}`),
        itemFixture(`multi${n}`, n, 4, n * 100),
      ]),
      post("Reject duplicate customer phone", "/auth/customer/signup", null, 409, { first_name: "Duplicate", user_phone_no: "+919000010201" }),
      post("Create development JWT", "/auth/dev/token", null, 200, { user_email: customerEmail(1) }),
      post("Verify delivery partner phone", "/auth/delivery-partner/verify-phone", null, 200, { idToken: "commerce-phone:+919000010401" }),
      post("Register delivery partner", "/auth/delivery-partner/signup", null, 201, { idToken: "commerce-phone:+919000010401", first_name: "Fixture Rider" }),
      itemFixture("fullrace", 1, 3, 80),
      itemFixture("limitedrace", 1, 2, 90),
      itemFixture("scratch", 1, 3, 65),
      post("Create canonical product", "/product/admin/create", "commerce_admin", 201, {
        product_name: "Commerce master rice", brand_name: "Fixture Brand", product_category_id: category,
        variants: [{ label: "1 kg", quantity_value: 1, quantity_unit: "kg", is_default: true }],
      }, save("commerce_master", "d.product_id")),
      get("List master products available to seller", `/product/seller/available/${shop(1)}`, seller(1), 200,
        save("commerce_master_variant", `d.items.find(i => i.product_id === ${read("commerce_master")}).variants[0].product_variant_id`)),
      post("Publish common seller product with master fallback", "/product/seller/create", seller(1), 201, {
        shop_id: shop(1), product_type: "common", product_id: "{{commerce_master}}",
        variants: [{ product_variant_id: "{{commerce_master_variant}}", price: 120, product_quantity: 2, available_quantity: 2 }],
      }),
      get("Public product detail", "/product/details/{{multi1_product}}"),
      get("Shop product summary", `/product/summary/${shop(1)}`),
      get("Shop category product summary", `/product/summary/${shop(1)}/${category}`),
      get("Nearby product discovery", `/product/${shopType}/28/77`),
      get("Shop category products", `/product/${shop(1)}/${category}`),
      get("Shop product list", `/product/${shop(1)}`),
      patch("Update seller product", "/product", seller(1), 200, { product_id: "{{scratch_product}}", is_active: true }),
    ] },
    { name: "Discovery, customer profile, favourites, cart, coupons and uploads", item: supportingApis() },
    { name: "Seller bank and KYC with simulated provider", item: actors.flatMap(bankFlow) },
  ]);
}

function supportingApis() {
  const admin = "commerce_admin";
  const buyer = customer(1);
  const shopId = shop(1);
  return [
    get("List categories by scope", `/categories?shop_id=${shopId}`),
    get("List categories by shop type query", `/categories?shop_type_id=${shopType}`),
    get("Category scope requires one filter", "/categories", null, 400),
    get("Category scope rejects simultaneous filters", `/categories?shop_id=${shopId}&shop_type_id=${shopType}`, null, 400),
    get("Category scope rejects an unknown shop", "/categories?shop_id=ffffffffffffffffffffffff", null, 404),
    get("Public category list", "/categories/product-categories"),
    get("Admin category list", "/categories/admin/product-categories", admin),
    get("Admin category detail", `/categories/admin/product-categories/${category}`, admin),
    patch("Admin category update", `/categories/update/${category}`, admin, 200, { product_category_name: "Commerce Pantry Updated" }),
    post("Create category for delete and restore", "/categories/create", admin, 200,
      { product_category_name: "Commerce Scratch Category", shop_type_ids: [shopType] }, save("scratch_category", "d.product_category_id || d._id")),
    del("Delete scratch category", "/categories/delete/{{scratch_category}}", admin),
    patch("Restore scratch category", "/categories/admin/product-categories/{{scratch_category}}/restore", admin, 200),
    get("List seller shops", "/shop/seller/shops", seller(1)),
    get("List public shops", "/shop/shops"),
    get("Find nearby shops", "/shop/nearby?latitude=28&longitude=77"),
    get("Shop details for customer", `/shop/${shopId}`),
    get("Authenticated shop detail", `/shop?shop_id=${shopId}`, seller(1)),
    patch("Update own shop", `/shop/${shopId}`, seller(1), 200, { shop_name: "Commerce Shop One" }),
    patch("Another seller cannot update the shop", `/shop/${shopId}`, seller(2), 404, { shop_name: "Unauthorized fixture update" }),
    post("Create scratch shop on development route", "/shop/seller/shops", seller(1), 201,
      { ...makeShop("Scratch"), seller_location: { coordinates: coords } }, save("scratch_shop", "d.shop_id || d._id || d.id")),
    patch("Update scratch shop on development route", "/shop/dev/shops/{{scratch_shop}}", null, 200, { shop_name: "Updated Scratch" }),
    del("Delete scratch shop", "/shop/seller/shops/{{scratch_shop}}", seller(1)),
    get("Read customer profile", "/users/me", buyer),
    patch("Update customer profile", "/users/me", buyer, 200, { first_name: "Commerce Updated" }),
    post("Add shop to favourites", `/shopFavourites/${shopId}`, buyer, 201),
    post("Repeat favourite without creating duplicate", `/shopFavourites/${shopId}`, buyer, 200),
    get("List favourites", "/shopFavourites?latitude=28&longitude=77", buyer, 200,
      save("commerce_favourite", `d.find(row => row.shop_id === ${read("commerce_shop_1")})._id`)),
    ...["Infinity", "-Infinity", "NaN", "1e309", "-1e309", "0", "-1"].map((distance) =>
      get(`Favourites reject distance ${distance}`, `/shopFavourites?latitude=28&longitude=77&distance=${distance}`, buyer, 400)),
    get("Favourites reject overflowing latitude", "/shopFavourites?latitude=1e309&longitude=77", buyer, 400),
    get("Favourites reject overflowing longitude", "/shopFavourites?latitude=28&longitude=-1e309", buyer, 400),
    get("Favourites accept the maximum finite distance", `/shopFavourites?latitude=28&longitude=77&distance=${encodeURIComponent(Number.MAX_VALUE)}`, buyer),
    patch("Update favourite note", "/shopFavourites/{{commerce_favourite}}", buyer, 200, { note: "Commerce fixture" }),
    del("Remove favourite", "/shopFavourites/{{commerce_favourite}}", buyer),
    post("Add scratch item to cart", "/cart", buyer, 201, cartItem("scratch")),
    patch("Cart rejects an amount above current stock", "/cart", buyer, 409, { ...cartItem("scratch"), quantity: 4 }),
    patch("Update scratch cart quantity", "/cart", buyer, 200, { ...cartItem("scratch"), quantity: 2 }),
    get("Read updated cart", "/cart", buyer),
    del("Remove own scratch cart item", `/cart/seller_product_id/{{scratch_product}}/shop_id/${shopId}/product_category_id/${category}?user_id={{commerce_customer_1_id}}`, buyer),
    del("Delete unused seller product", "/product/{{scratch_product}}", seller(1)),
    post("Create coupon campaign", "/admin/coupons", admin, 201,
      { code: "COMMERCE10", type: "fixed", value: 10 }, save("commerce_coupon", "d.coupon_id || d._id || d.id")),
    get("List admin coupon campaigns", "/admin/coupons", admin),
    get("Read coupon campaign", "/admin/coupons/{{commerce_coupon}}", admin),
    patch("Update coupon campaign", "/admin/coupons/{{commerce_coupon}}", admin, 200, { value: 12 }),
    patch("Activate coupon campaign", "/admin/coupons/{{commerce_coupon}}/status", admin, 200, { is_active: true }),
    get("List assigned customer coupons", "/coupons", buyer),
    del("Delete coupon campaign", "/admin/coupons/{{commerce_coupon}}", admin),
    post("Generate presigned upload URL", "/uploads/presigned-url", seller(1), 200, { content_type: "image/jpeg" },
      expect("Contents are scoped to seller and expire in 60 seconds", "pm.expect(d.object_path).to.match(/^individual\\//); pm.expect(d.upload_url).to.include('X-Amz-Expires=60');")),
    post("Register isolated profile deletion account", "/auth/customer/signup", null, 201,
      { first_name: "Scratch Profile", user_phone_no: "+919000010299" }, save("scratch_profile_token", "d.token")),
    del("Soft delete isolated profile", "/users/me", "scratch_profile"),
    get("Deleted profile is no longer returned", "/users/me", "scratch_profile", 404),
  ];
}

function bankFlow(n) {
  const path = "/seller/payment-account";
  const firebase_id_token = `commerce-phone:${phone(n)}`;
  const bank = { account_number: `11000000100${n}`, account_holder: `Seller ${n}`, ifsc: "TEST0000001" };
  const mask = (lastFour) => expect("Account number is masked and response is not cacheable",
    `pm.expect(d.bank_account_last_four).to.eql('${lastFour}'); pm.expect(JSON.stringify(d)).not.to.include('account_number'); pm.expect(pm.response.headers.get('Cache-Control')).to.eql('no-store');`);
  return [
    get(`Seller ${n} starts without a payment account`, path, seller(n), 404),
    post(`Register bank account for seller ${n}`, path, seller(n), 200, { firebase_id_token, name: `Commerce Seller ${n}`, bank,
      kyc_details: { account_type: "INDIVIDUAL", pan: "ABCDE1234F" } }, mask(`100${n}`)),
    patch(`Wrong phone cannot update seller ${n} bank`, path, seller(n), 403,
      { firebase_id_token: "commerce-phone:+919000010999", bank }, undefined, { "Idempotency-Key": key(n) }),
    patch(`Update seller ${n} bank account`, path, seller(n), 200,
      { firebase_id_token, bank: { ...bank, account_number: `11000000200${n}` } }, mask(`200${n}`), { "Idempotency-Key": key(n) }),
    get(`Read updated masked seller ${n} account`, path, seller(n), 200, mask(`200${n}`)),
    post(`Upload seller ${n} KYC document`, `${path}/documents`, seller(n), 200,
      { firebase_id_token, doc_type: "PAN", file_base64: "JVBERi0xLjQK" }, undefined, { "Idempotency-Key": key(n + 3) }),
  ];
}

const orderStatus = (value) => expect(`Order status ${value}`, `pm.expect(d.status).to.eql('${value}');`);
const paymentStatus = (value) => expect(`Payment status ${value}`, `pm.expect(d.payment_status).to.eql('${value}');`);
const orderPath = (id) => `${orders}/{{${id}_order}}`;
const shopOrderPath = (id, n) => `${orderPath(id)}/shop-orders/{{${id}_shop_${n}}}`;
const paymentPath = (id) => `/payments/orders/{{${id}_order}}`;

function place(name, id, n, method, expected = 201, shops = [1]) {
  const saveShops = shops.map((s) => save(`${id}_shop_${s}`,
    `d.shop_orders.find(row => row.shop_id === ${read(`commerce_shop_${s}`)}).shop_order_id`));
  return post(name, orders, customer(n), expected, { address, payment_method: method }, [
    save(`${id}_order`, "d.order_id"), save(`${id}_number`, "d.order_number"), ...saveShops,
  ].join("\n"), { "Idempotency-Key": `${id}-commerce-placement` });
}

function prepareShop(id, n) {
  const path = shopOrderPath(id, n);
  return [
    patch(`Seller ${n} accepts ${id}`, `${path}/accept`, seller(n), 200),
    patch(`Seller ${n} packs ${id}`, `${path}/pack`, seller(n), 200, undefined,
      save(`${id}_pickup_${n}`, "d.shop_orders[0].pickup_otp.code")),
  ];
}

function pickup(id, n) {
  return patch(`Verify shop ${n} pickup for ${id}`, `${shopOrderPath(id, n)}/pickup`, "rider", 200,
    { otp: `{{${id}_pickup_${n}}}` });
}

function verifyCustomer(id, n) {
  return [
    patch(`Read customer OTP for ${id}`, `${orderPath(id)}/delivery/customer-otp/refresh`, customer(n), 200, undefined,
      save(`${id}_customer_otp`, "d.customer_otp.code")),
    patch(`Verify customer OTP for ${id}`, `${orderPath(id)}/delivery/customer-otp`, "rider", 200,
      { otp: `{{${id}_customer_otp}}` }),
  ];
}

function finish(id, n) {
  return [
    patch(`Deliver ${id}`, `${orderPath(id)}/delivery/complete`, "rider", 200, undefined, orderStatus("delivered")),
    get(`Read archived ${id}`, orderPath(id), customer(n), 200, orderStatus("delivered")),
  ];
}

function signedProviderEvent(name, body, ignored) {
  return commerceRequest(name, "POST", "/payments/cashfree/webhook", null, 200, {
    body, before: `const signing = require('crypto-js'); const timestamp = String(Date.now());
const raw = pm.variables.replaceIn(pm.request.body.raw);
pm.request.headers.upsert({key:'x-webhook-timestamp',value:timestamp});
pm.request.headers.upsert({key:'x-webhook-signature',value:signing.HmacSHA256(timestamp + raw, pm.environment.get('webhook_secret')).toString(signing.enc.Base64)});`,
    check: expect("Duplicate handling", `pm.expect(d.ignored).to.eql(${ignored});`),
  });
}

function signedCapture(id, name, eventId, ignored) {
  return signedProviderEvent(name, { type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: `{{${id}_number}}` },
    payment: { cf_payment_id: eventId, payment_status: "SUCCESS" } } }, ignored);
}

export function settlementWebhookCollection(receipts) {
  return commerceCollection("Signed settlement events for three sellers", receipts.flatMap(({ n, body }) => [
    signedProviderEvent(`Record provider settlement for seller ${n}`, body, false),
    signedProviderEvent(`Ignore same settlement event for seller ${n}`, body, true),
  ]));
}

export function viewReconciledSettlements(receipts) {
  return commerceCollection("Read reconciled settlement and obligation for each seller", receipts.flatMap(({ n, moneyPaise, settlementId }) => [
    get(`Read seller ${n} confirmed settlement`, "/seller/settlements", seller(n), 200,
      expect("Seller only sees their settled amount", `pm.expect(d.items).to.have.length(1); pm.expect(d.items.find(row => row.cashfree_settlement_id === '${settlementId}').net_paise).to.eql(${moneyPaise});`)),
    get(`Read seller ${n} reconciled order obligation`, "/seller/settlement-obligations", seller(n), 200,
      expect("Allocated split is visible on the seller obligation", `pm.expect(d.items.find(row => row.order_id === ${read("three_online_order")}).settled_paise).to.eql(${moneyPaise});`)),
  ]));
}

export function multiShopCollection(method) {
  const id = `three_${method}`;
  const order = orderPath(id);
  const payment = paymentPath(id);
  const buyer = customer(1);
  const amount = (total) => expect(`Authoritative total ${total}`, `pm.expect(d.pricing.payable_amount).to.eql(${total});`);
  const counts = expect("Three shops and one parent order", "pm.expect(d.shop_orders).to.have.length(3); pm.expect(new Set(d.shop_orders.map(row => row.shop_id)).size).to.eql(3);");
  return commerceCollection(`Three shops, one ${method.toUpperCase()} order`, [
    ...actors.map((n) => post(`Add shop ${n} item for ${method}`, "/cart", buyer, 201, cartItem(`multi${n}`))),
    get(`Preview three shops for ${method}`, `${orders}/checkout-preview`, buyer, 200,
      expect("Three shops cost 600 plus a single delivery fee of 30", "pm.expect(d.shops).to.have.length(3); pm.expect(d.items_total).to.eql(600); pm.expect(d.payable_amount).to.eql(630);")),
    place(`Place three-shop ${method} order`, id, 1, method, 201, actors),
    get(`Verify three shop orders and total on ${method}`, order, buyer, 200, `${counts}\n${amount(630)}`),
    get("Other customer cannot view parent order", order, customer(2), 404),
    ...actors.map((n) => get(`Seller ${n} only sees their shop leg`, `${orders}/seller`, seller(n), 200,
      expect("Exactly one shop leg for this seller", `const found = d.items.find(o => o.order_id === ${read(`${id}_order`)}); pm.expect(found.shop_orders).to.have.length(1); pm.expect(found.shop_orders[0].shop_id).to.eql(${read(`commerce_shop_${n}`)});`))),
    patch("Wrong seller cannot accept another seller leg", `${shopOrderPath(id, 1)}/accept`, seller(2), 404),
    ...actors.flatMap((n) => prepareShop(id, n)),
    get("Packed parent appears in rider task list", `${orders}/delivery/tasks`, "rider", 200,
      expect("Matching order listed", `pm.expect(d.items.map(o => o.order_id)).to.include(${read(`${id}_order`)});`)),
    patch("Rider claims one parent order", `${order}/delivery/accept`, "rider", 200),
    get("Rider sees all three pickups in one task", `${orders}/delivery/my-tasks`, "rider", 200,
      expect("One order contains all pickups", `pm.expect(d.items.find(o => o.order_id === ${read(`${id}_order`)}).shop_orders).to.have.length(3);`)),
    pickup(id, 1), pickup(id, 2),
    patch("Customer delivery OTP unavailable before last pickup", `${order}/delivery/customer-otp/refresh`, buyer, 409),
    post("Online link unavailable before last pickup", `${payment}/link`, buyer, 409),
    patch("Completion blocked before last pickup", `${order}/delivery/complete`, "rider", 409),
    pickup(id, 3),
    ...verifyCustomer(id, 1),
    ...(method === "cod" ? [post("Collect one COD payment for three shops", `${payment}/cash-collection`, "rider", 200,
      undefined, expect("Cash collection is 630", "pm.expect(d.amount).to.eql(630);"))] : [
      post("Create one online payment session for three shops", `${payment}/link`, buyer, 200),
      signedCapture(id, "Apply verified capture for the three-shop order", "82012", false),
      signedCapture(id, "Ignore replay of the three-shop capture", "82012", true),
    ]),
    get(`Verify paid ${method} parent`, `${payment}/status`, buyer, 200, paymentStatus("paid")),
    ...finish(id, 1),
    get(`Read parent order in ${method} history`, `${orders}/history`, buyer, 200,
      expect("Parent archived once", `pm.expect(d.items.filter(o => o.order_id === ${read(`${id}_order`)})).to.have.length(1);`)),
    ...actors.flatMap((n) => [get(`Read seller ${n} obligations after ${method}`, "/seller/settlement-obligations", seller(n)),
      get(`Read seller ${n} settlements`, "/seller/settlements", seller(n))]),
  ]);
}

export function prepareRace(stock) {
  return commerceCollection(`Prepare three carts for ${stock}`, actors.map((n) =>
    post(`Customer ${n} adds the same seller item`, "/cart", customer(n), 201, cartItem(stock))));
}

export function raceRequest(stock, n) {
  return commerceCollection(`${stock} checkout, customer ${n}`, [
    place(`Customer ${n} concurrently places ${stock}`, `${stock}_${n}`, n, "cod", stock === "fullrace" ? 201 : [201, 409]),
  ]);
}

export function deliverRaceWinners(stock, winners) {
  return commerceCollection(`Fulfil all ${stock} orders`, winners.flatMap((n) => {
    const id = `${stock}_${n}`;
    return [...prepareShop(id, 1), patch(`Claim ${id}`, `${orderPath(id)}/delivery/accept`, "rider", 200),
      pickup(id, 1), ...verifyCustomer(id, n),
      post(`Collect cash for ${id}`, `${paymentPath(id)}/cash-collection`, "rider", 200), ...finish(id, n)];
  }));
}

export function retryAfterRelease(winners, loser) {
  const first = `limitedrace_${winners[0]}`;
  const second = `limitedrace_${winners[1]}`;
  const retry = `limitedrace_${loser}`;
  return commerceCollection("Cancel, release one unit, retry, and restore inventory", [
    get("Out-of-stock customer keeps their cart item", "/cart", customer(loser), 200,
      expect("The unpurchased item remains in the cart", `pm.expect(d.flatMap(shop => shop.items).some(item => item.seller_product_id === ${read("limitedrace_product")})).to.eql(true);`)),
    patch("Cancel first winning order to free one unit", `${orderPath(first)}/cancel`, customer(winners[0]), 200,
      { reason: "Release one unit" }, orderStatus("cancelled")),
    place("Initially rejected customer retries with original key", retry, loser, "cod"),
    patch("Cancel remaining original order", `${orderPath(second)}/cancel`, customer(winners[1]), 200,
      { reason: "End inventory fixture" }, orderStatus("cancelled")),
    patch("Cancel retry order", `${orderPath(retry)}/cancel`, customer(loser), 200,
      { reason: "End inventory fixture" }, orderStatus("cancelled")),
  ]);
}

export function checkoutCouponCampaigns() {
  return commerceCollection("Create campaigns for coupon checkout", [
    post("Create reusable checkout campaign", "/admin/coupons", "commerce_admin", 201,
      { code: "CARTCOUPON20", type: "fixed", value: 20, min_order_value: 50 }, save("checkout_coupon", "d.coupon_id || d._id || d.id")),
    post("Create first-order campaign", "/admin/coupons", "commerce_admin", 201,
      { code: "FIRSTORDER5", type: "fixed", value: 5, is_first_order: true }, save("first_order_coupon", "d.coupon_id || d._id || d.id")),
  ]);
}

function couponPlace(id, name, coupon, expected, n = 1) {
  return post(name, orders, customer(n), expected, { address, payment_method: "cod", coupon_id: `{{${coupon}}}` },
    expected === 201 ? [save(`${id}_order`, "d.order_id"), save(`${id}_shop_1`, "d.shop_orders[0].shop_order_id"),
      expect("Coupon reduces total by 20 to 110", "pm.expect(d.pricing.coupon_discount).to.eql(20); pm.expect(d.pricing.payable_amount).to.eql(110);")].join("\n") : undefined,
    { "Idempotency-Key": `${id}-coupon-placement` });
}

export function reserveCheckoutCoupon() {
  return commerceCollection("Coupon placement and first-order eligibility", [
    get("List the assigned coupons before checkout", "/coupons", customer(1)),
    post("Add item for coupon checkout", "/cart", customer(1), 201, cartItem("multi1")),
    get("Checkout preview leaves coupon unconsumed", "/orders/checkout-preview", customer(1), 200,
      expect("Preview retains the undiscounted price", "pm.expect(d.payable_amount).to.eql(130);")),
    couponPlace("first_order", "Returning customer cannot use a first-order coupon", "first_order_coupon", 409),
    couponPlace("coupon_first", "Place order with the assigned coupon", "checkout_coupon", 201),
  ]);
}

export function cancelCouponOrder() {
  return commerceCollection("Coupon release on order cancellation", [
    patch("Cancel before packing and release coupon", `${orderPath("coupon_first")}/cancel`, customer(1), 200,
      { reason: "Verify coupon re-use after cancellation" }, orderStatus("cancelled")),
  ]);
}

export function redeemCheckoutCoupon() {
  const id = "coupon_second";
  return commerceCollection("Coupon re-use, consumption, and duplicate rejection", [
    post("Restage cart after discount order cancellation", "/cart", customer(1), 201, cartItem("multi1")),
    couponPlace(id, "Released coupon can be applied again", "checkout_coupon", 201),
    ...prepareShop(id, 1),
    patch("Claim discounted order", `${orderPath(id)}/delivery/accept`, "rider", 200),
    pickup(id, 1), ...verifyCustomer(id, 1),
    post("Collect discounted COD amount", `${paymentPath(id)}/cash-collection`, "rider", 200, undefined,
      expect("Only the discounted 110 is collected", "pm.expect(d.amount).to.eql(110);")),
    ...finish(id, 1),
    post("Restage cart after discount order delivery", "/cart", customer(1), 201, cartItem("multi1")),
    couponPlace("coupon_used", "Used coupon cannot discount another order", "checkout_coupon", 409),
    del("Remove coupon fixture item from cart", `/cart/seller_product_id/{{multi1_product}}/shop_id/${shop(1)}/product_category_id/${category}?user_id={{commerce_customer_1_id}}`, customer(1)),
  ]);
}
