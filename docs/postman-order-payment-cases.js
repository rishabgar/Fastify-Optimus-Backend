const address = { recipient_name: "Fixture Customer", phone: "9000005555", address: "Fixture address", coordinates: [77, 28] };
const refundKey = "63031218-1668-42e5-9d0c-8200ab1b590f";
const refundBody = { reason: "Fixture approved fee refund", delivery_fee_refund_paise: 500, delivery_fee_exception_reason: "Fixture late delivery" };
const commonTests = `
const response = pm.response.json();
const d = response.data;
pm.test('HTTP status', () => pm.response.to.have.status(EXPECTED));
pm.test('Response envelope', () => {
  pm.expect(Object.keys(response).sort()).to.eql(['data', 'message', 'status']);
  pm.expect(response.status).to.eql(EXPECTED < 400 ? 'success' : 'fail');
  pm.expect(response.message).to.be.a('string').and.not.empty;
  if (EXPECTED >= 400) pm.expect(d).to.equal(null);
  else pm.expect(d).to.be.an('object');
});`;

function request(name, method, path, role, expected, { body, headers = {}, test, before } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const header = Object.entries({
    ...(role ? { Authorization: `Bearer {{${role}_token}}` } : {}),
    ...(raw !== undefined ? { "Content-Type": "application/json" } : {}), ...headers,
  }).map(([key, value]) => ({ key, value }));
  const script = (listen, source) => ({ listen, script: { type: "text/javascript", exec: source.trim().split("\n") } });
  return { name, request: { method, url: `{{base_url}}${path}`, header,
    ...(raw !== undefined ? { body: { mode: "raw", raw } } : {}),
  }, event: [
    ...(before ? [script("prerequest", before)] : []),
    script("test", `${commonTests.replaceAll("EXPECTED", String(expected))}\n${test ?? ""}`),
  ] };
}

const check = (name, expr) => `pm.test(${JSON.stringify(name)}, () => { ${expr} });`;
const save = (key, expr) => `if (d) pm.collectionVariables.set('${key}', ${expr});`;
const status = (value) => check(`Order status ${value}`, `pm.expect(d.status).to.eql('${value}');`);
const paid = (value) => check(`Payment status ${value}`, `pm.expect(d.payment_status).to.eql('${value}');`);
const noStore = check("Sensitive response is not cacheable", "pm.expect(pm.response.headers.get('Cache-Control')).to.eql('no-store');");
const omitsOtps = check("Response omits OTPs", "pm.expect(JSON.stringify(d)).not.to.match(/customer_otp|pickup_otp/);");
const noTimestamps = check("No Mongoose timestamps", "pm.expect(JSON.stringify(d)).not.to.match(/createdAt|updatedAt/);");

function scenario(role, method, key = `fixture-${role}-placement`) {
  const order = `/orders/{{${role}_order}}`;
  const shop = `${order}/shop-orders/{{${role}_shop_order}}`;
  const payment = `/payments/orders/{{${role}_order}}`;
  const place = (name, expected, body = { address, payment_method: method }, test) => request(name, "POST", "/orders", role, expected, {
    body, headers: { "Idempotency-Key": key }, test,
  });
  const first = place(`Place ${role} order`, 201, undefined, [status("processing"), noTimestamps, omitsOtps,
    save(`${role}_order`, "d.order_id"), save(`${role}_number`, "d.order_number"),
    save(`${role}_shop_order`, "d.shop_orders[0].shop_order_id"),
  ].join("\n"));
  function patch(name, tail, actor, expected, options) { return request(name, "PATCH", `${order}${tail}`, actor, expected, options); }
  function shopPatch(name, tail, actor, expected, options) { return request(name, "PATCH", `${shop}${tail}`, actor, expected, options); }
  function pay(name, verb, tail, actor, expected, test) { return request(name, verb, `${payment}/${tail}`, actor, expected, { test }); }
  function fulfilment() {
    const invalidPickup = (attempt) => shopPatch(`Incorrect pickup OTP attempt ${attempt}`, "/pickup", "rider", 400, {
      before: `pm.variables.set('wrongOtp', pm.collectionVariables.get('${role}_pickup') === '000000' ? '111111' : '000000');`,
      body: { otp: "{{wrongOtp}}" },
    });
    return [
      patch("Cannot claim before packing", "/delivery/accept", "rider", 409),
      shopPatch("Other seller cannot accept", "/accept", "other_seller", 404),
      shopPatch("Cannot pack before accepting", "/pack", "seller", 409),
      shopPatch("Seller accepts", "/accept", "seller", 200),
      shopPatch("Duplicate seller accept", "/accept", "seller", 409),
      shopPatch("Seller packs", "/pack", "seller", 200, { test: save(`${role}_pickup`, "d.shop_orders[0].pickup_otp.code") }),
      shopPatch("Seller reads current pickup OTP", "/pickup-otp/refresh", "seller", 200, {
        test: check("Active OTP preserved", `pm.expect(d.pickup_otp.code).to.eql(pm.collectionVariables.get('${role}_pickup'));`),
      }),
      request("Packed order is available", "GET", "/orders/delivery/tasks", "rider", 200, {
        test: check("Task is listed", `pm.expect(d.items.map(o => o.order_id)).to.include(pm.collectionVariables.get('${role}_order'));`),
      }),
      patch("Packed order cannot be cancelled", "/cancel", role, 409, { body: {} }),
      patch("Rider claims task", "/delivery/accept", "rider", 200, { test: omitsOtps }),
      patch("Another rider cannot claim assigned task", "/delivery/accept", "other_rider", 409),
      shopPatch("Another rider cannot perform pickup", "/pickup", "other_rider", 409, { body: { otp: `{{${role}_pickup}}` } }),
      ...((role === "cod") ? [1, 2, 3, 4, 5].map(invalidPickup) : [invalidPickup(1)]),
      ...(role === "cod" ? [
        shopPatch("Correct pickup OTP is locked after five failures", "/pickup", "rider", 409, { body: { otp: `{{${role}_pickup}}` } }),
        shopPatch("Seller refreshes locked pickup OTP", "/pickup-otp/refresh", "seller", 200,
          { test: save(`${role}_pickup`, "d.pickup_otp.code") }),
      ] : []),
      shopPatch("Rider verifies pickup", "/pickup", "rider", 200, { body: { otp: `{{${role}_pickup}}` }, test: `${status("out_for_delivery")}\n${omitsOtps}` }),
      shopPatch("Pickup replay is rejected", "/pickup", "rider", 409, { body: { otp: `{{${role}_pickup}}` } }),
      patch("Customer obtains delivery OTP", "/delivery/customer-otp/refresh", role, 200, { test: save(`${role}_customer_otp`, "d.customer_otp.code") }),
      patch("Delivery requires verification and payment", "/delivery/complete", "rider", 409),
    ];
  }
  function verify() {
    return patch("Rider verifies customer delivery OTP", "/delivery/customer-otp", "rider", 200, { body: { otp: `{{${role}_customer_otp}}` }, test: omitsOtps });
  }
  function archive() {
    return [
      patch("Rider completes delivery", "/delivery/complete", "rider", 200, { test: status("delivered") }),
      patch("Delivery cannot be completed twice", "/delivery/complete", "rider", 409),
      request("Customer can read archived order", "GET", order, role, 200, { test: `${status("delivered")}\n${noTimestamps}\n${omitsOtps}` }),
      request("Customer history includes order", "GET", "/orders/history", role, 200, {
        test: check("History contains order", `pm.expect(d.items.map(o => o.order_id)).to.include(pm.collectionVariables.get('${role}_order'));`),
      }),
    ];
  }
  return { order, shop, place, first, patch, shopPatch, pay, fulfilment, verify, archive };
}

function webhook(name, paymentId, expected, test, { corrupt = false, raw, type = "PAYMENT_SUCCESS_WEBHOOK" } = {}) {
  const body = raw ?? JSON.stringify({ type, data: { order: { order_id: "{{online_number}}", order_amount: 180, order_currency: "INR" },
    payment: { cf_payment_id: paymentId, payment_status: type === "PAYMENT_FAILED_WEBHOOK" ? "FAILED" : "SUCCESS" } } });
  return request(name, "POST", "/payments/cashfree/webhook", null, expected, { body, test, before: `
    const signing = require('crypto-js');
    const timestamp = String(Date.now());
    const raw = pm.variables.replaceIn(pm.request.body.raw);
    const signature = signing.HmacSHA256(timestamp + raw, pm.environment.get('webhook_secret')).toString(signing.enc.Base64);
    pm.request.headers.upsert({ key: 'x-webhook-timestamp', value: timestamp });
    pm.request.headers.upsert({ key: 'x-webhook-signature', value: ${corrupt ? "'invalid-signature'" : "signature"} });
  ` });
}

export function createOrderPaymentCollection() {
  const cod = scenario("cod", "cod");
  const online = scenario("online", "online");
  const cancel = scenario("cancel", "cod");
  const reject = scenario("reject", "cod");
  const unavailable = scenario("unavailable", "cod");
  const refundPath = `/payments/admin${online.order}/refunds`;
  const refund = (name, actor, expected, body = refundBody, key = refundKey, test, path = refundPath) => request(name, "POST", path, actor, expected,
    { body, headers: { "Idempotency-Key": key }, test });
  const ignored = (value) => check(`Webhook ignored is ${value}`, `pm.expect(d.ignored).to.eql(${value});`);
  return { info: { name: "Optimuskart Statefully Tested Orders and Payments", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" }, item: [
    { name: "COD order and fulfilment", item: [
      request("Preview uses current cart price", "GET", "/orders/checkout-preview", "cod", 200,
        { test: check("Subtotal and fee", "pm.expect(d.items_total).to.eql(150); pm.expect(d.payable_amount).to.eql(180);") }),
      cod.first,
      cod.place("Identical placement replay", 201, undefined, check("Same order returned", "pm.expect(d.order_id).to.eql(pm.collectionVariables.get('cod_order'));")),
      cod.place("Same key with a different payment method is rejected", 409, { address, payment_method: "online" }),
      request("Cart cleared after placement", "GET", "/orders/checkout-preview", "cod", 400),
      request("Another customer cannot read the order", "GET", cod.order, "online", 404),
      request("Active order is listed", "GET", "/orders/mine?limit=1", "cod", 200,
        { test: check("Active order ID", "pm.expect(d.items.map(o => o.order_id)).to.eql([pm.collectionVariables.get('cod_order')]);") }),
      cod.pay("Another customer cannot read COD payment", "GET", "status", "online", 404),
      cod.pay("COD cannot generate online checkout", "POST", "link", "cod", 409),
      cod.patch("Set rider earning", "/delivery/earning", "admin", 200, { body: { earning_amount: 25 } }),
      ...cod.fulfilment(),
      cod.pay("Cash collection before customer OTP", "POST", "cash-collection", "rider", 409),
      cod.patch("Incorrect customer OTP", "/delivery/customer-otp", "rider", 400, {
        before: "pm.variables.set('wrongOtp', pm.collectionVariables.get('cod_customer_otp') === '000000' ? '111111' : '000000');",
        body: { otp: "{{wrongOtp}}" },
      }),
      cod.verify(),
      cod.pay("Cash collection by another rider", "POST", "cash-collection", "other_rider", 409),
      cod.pay("Cash collection records authoritative total", "POST", "cash-collection", "rider", 200,
        `${check("COD payment amount and status", "pm.expect(d.amount).to.eql(180); pm.expect(d.status).to.eql('paid');")}\n${save("cash_id", "d._id")}`),
      cod.pay("Cash collection replay returns same payment", "POST", "cash-collection", "rider", 200,
        check("Same payment", "pm.expect(d._id).to.eql(pm.collectionVariables.get('cash_id'));")),
      ...cod.archive(),
      cod.pay("Archived COD payment status", "GET", "status", "cod", 200, `${paid("paid")}\n${noStore}`),
      request("Seller sees delivered earnings", "GET", "/orders/seller/earnings?period=today", "seller", 200),
      request("Rider sees delivery earnings", "GET", "/orders/delivery/earnings", "rider", 200,
        { test: check("One earning of 25", "pm.expect(d.items.filter(o => o.order_id === pm.collectionVariables.get('cod_order')).map(o => o.amount)).to.eql([25]);") }),
    ] },
    { name: "Online capture and refunds", item: [
      online.first,
      online.pay("Online checkout before pickup", "POST", "link", "online", 409),
      ...online.fulfilment(), online.verify(),
      online.pay("Online order rejects cash collection", "POST", "cash-collection", "rider", 409),
      online.pay("Other customer cannot create payment session", "POST", "link", "cod", 404),
      online.pay("Create Cashfree session", "POST", "link", "online", 200, `${noStore}\n${save("online_attempt", "d.payment_id")}\n${save("online_session", "d.payment_session_id")}`),
      online.pay("Reuse active Cashfree session", "POST", "link", "online", 200, check("Same attempt and session", "pm.expect(d.payment_id).to.eql(pm.collectionVariables.get('online_attempt')); pm.expect(d.payment_session_id).to.eql(pm.collectionVariables.get('online_session'));")),
      online.pay("No payment before verified capture", "GET", "status", "online", 200, paid("pending")),
      webhook("Invalid webhook signature", "81002", 401, undefined, { corrupt: true }),
      webhook("Signed malformed webhook JSON", "81002", 400, undefined, { raw: "{" }),
      webhook("Provider records failed attempt", "81000", 200, ignored(false), { type: "PAYMENT_FAILED_WEBHOOK" }),
      webhook("Duplicate failed attempt is ignored", "81000", 200, ignored(true), { type: "PAYMENT_FAILED_WEBHOOK" }),
      online.pay("Failed attempt leaves the order pending for retry", "GET", "status", "online", 200, paid("pending")),
      webhook("Wrong capture amount is held for review", "81001", 200, ignored(true)),
      online.pay("Amount mismatch does not pay order", "GET", "status", "online", 200, paid("pending")),
      online.pay("Unresolved mismatch blocks a new session", "POST", "link", "online", 409),
      webhook("Verified matching capture", "81002", 200, ignored(false)),
      webhook("Duplicate capture event", "81002", 200, ignored(true)),
      online.pay("Confirmed online payment status", "GET", "status", "online", 200, `${paid("paid")}\n${noStore}`),
      online.pay("Paid order cannot open a second session", "POST", "link", "online", 409),
      ...online.archive(),
      refund("Admin outside allowlist cannot refund", "other_admin", 403),
      refund("COD payment is not eligible for Cashfree refund", "admin", 409, refundBody, refundKey, undefined, `/payments/admin${cod.order}/refunds`),
      refund("Completed delivery fee refund requires exception reason", "admin", 409,
        { reason: refundBody.reason, delivery_fee_refund_paise: 500 }),
      refund("Refund cannot exceed the captured fee", "admin", 409, { ...refundBody, delivery_fee_refund_paise: 3001 }),
      refund("Approve exceptional fee refund", "admin", 200, refundBody, refundKey,
        `${check("Successful fee refund of 500 paise", "pm.expect(d.delivery_fee_refund_paise).to.eql(500); pm.expect(d.status).to.eql('success');")}\n${save("refund_id", "d.refund_id")}`),
      refund("Refund replay returns the same approval", "admin", 200, refundBody, refundKey, check("Same refund", "pm.expect(d.refund_id).to.eql(pm.collectionVariables.get('refund_id'));")),
      refund("Same refund key with a changed amount is rejected", "admin", 409, { ...refundBody, delivery_fee_refund_paise: 1000 }),
      request("Read approved archived-order refund", "GET", `${refundPath}/{{refund_id}}`, "admin", 200, { test: noStore }),
    ] },
    { name: "Cancellation, rejection and unavailable inventory", item: [
      unavailable.place("Out-of-stock checkout rejects placement", 409),
      cancel.place("Unknown saved address rejects placement", 404, { address: { saved_address_id: "aaaaaaaaaaaaaaaaaaaaaaaa" }, payment_method: "cod" }),
      cancel.place("Longitude above 180 is a client validation error", 400, { address: { ...address, coordinates: [181, 28] }, payment_method: "cod" }),
      cancel.first,
      cancel.patch("Another customer cannot cancel", "/cancel", "cod", 404, { body: {} }),
      cancel.patch("Customer cancels unpicked order", "/cancel", "cancel", 200, { body: { reason: "Fixture cancellation" }, test: status("cancelled") }),
      cancel.patch("Cancelled order cannot be cancelled again", "/cancel", "cancel", 404, { body: {} }),
      reject.first,
      reject.shopPatch("Seller rejects all items", "/reject", "seller", 200, { body: { reason: "Fixture rejection" }, test: status("cancelled") }),
      request("Rejected order is preserved in history", "GET", reject.order, "reject", 200, { test: status("cancelled") }),
      request("Favourites rejects non-finite distance with MongoDB connected", "GET", "/shopFavourites?latitude=28&longitude=77&distance=1e309", "cod", 400),
    ] },
  ] };
}
