# Delivery partner API

Use the base URL of your Optimuskart deployment. The local default is `http://localhost:3000`. Send `Content-Type: application/json` for requests with JSON bodies. Runnable examples are in the [Postman collection](postman/Optimuskart.postman_collection.json).

The onboarding endpoints use a Firebase ID token from phone sign-in. All delivery, payment, and earnings endpoints below require `Authorization: Bearer <backend_jwt>` with the `delivery_partner` role. Onboarding returns phone verification and profile data. The current backend has no login or token exchange endpoint that issues a delivery-partner JWT. Claiming a task also requires an account that is already marked `available`. Signup leaves availability unset, and there is no partner-facing availability endpoint.

## Onboarding

### Verify phone

`POST /auth/delivery-partner/verify-phone`

Verifies the Firebase phone sign-in and returns the phone number from the token.

**Body** — `idToken` is a required string. There are no path or query parameters.

**Response · 200**

```json
{
  "status": "success",
  "message": "Phone number verified successfully",
  "data": { "user_phone_no": "+12025550113", "verified": true }
}
```

An invalid token or a token from a different sign-in provider returns `401`.

### Register a delivery partner

`POST /auth/delivery-partner/signup`

Creates a partner profile using the phone number from the Firebase token. There are no path or query parameters.

| JSON body field | Required | Description |
| --- | --- | --- |
| `idToken` | Yes | Firebase ID token from phone sign-in. |
| `first_name` | Yes | Non-empty string after trimming. |
| `last_name` | No | String. |
| `user_email` | No | Email string. The server normalizes it to lowercase. |
| `profile_image` | No | String identifying the profile image. |
| `vehicle_type` | No | `bike`, `scooter`, `car`, `bicycle`, `other`, or `null`. |

**Response · 201**

```json
{
  "status": "success",
  "message": "Delivery partner registered successfully",
  "data": {
    "id": "000000000000000000000004",
    "user_phone_no": "+12025550113",
    "first_name": "Test Rider",
    "vehicle_type": "bike",
    "user_type": "delivery_partner"
  }
}
```

The response can also include the optional profile fields supplied at signup. An invalid Firebase token returns `401`. A duplicate phone number or email returns `409`.

## Delivery workflow

List available tasks, accept an order, verify pickup at each shop, and verify the customer's OTP. Record cash collection for a payable COD order, then complete delivery after payment is satisfied.

| Method and URL | What it does | Parameters | Success response |
| --- | --- | --- | --- |
| `GET /orders/delivery/tasks` | Lists unassigned orders with at least one packed shop order, newest first. | Optional query `page`, `limit`. | `200`. [Paginated delivery orders](#paginated-delivery-orders). |
| `PATCH /orders/:order_id/delivery/accept` | Assigns the task to the authenticated partner and marks the partner busy. | Required path `order_id`. No body. | `200`. [Updated delivery order](#delivery-order). |
| `GET /orders/delivery/my-tasks` | Lists the partner's assigned orders, newest first. Archived orders are excluded. | Optional query `page`, `limit`. | `200`. [Paginated delivery orders](#paginated-delivery-orders). |
| `PATCH /orders/:order_id/shop-orders/:shop_order_id/pickup` | Verifies the seller's OTP for a packed shop order and moves it to `out_for_delivery`. | Required path `order_id`, `shop_order_id`. Required body `otp`. | `200`. [Updated delivery order](#delivery-order). |
| `PATCH /orders/:order_id/delivery/customer-otp` | Verifies the customer's OTP once the assigned order is out for delivery. | Required path `order_id`. Required body `otp`. | `200`. [Updated delivery order](#delivery-order). |
| `POST /payments/orders/:order_id/cash-collection` | Records cash collected for the assigned COD order after customer OTP verification. Uses the server's payable amount. | Required path `order_id`. No body. | `200`. [Payment receipt](#payment-receipt). |
| `PATCH /orders/:order_id/delivery/complete` | Marks the assigned order delivered, records the partner's earnings, and releases the partner for another task. Requires verified customer OTP, all active shop orders out for delivery, payment `paid` or `not_required`, and any pending refund resolved. | Required path `order_id`. No body. | `200`. [Updated delivery order](#delivery-order) with `status: "delivered"` and `delivered_at`. |

Path IDs are 24-character hexadecimal strings. Use `shop_order_id` from the order's `shop_orders` array. Neither OTP code is returned to the partner. The seller supplies the pickup OTP and the customer supplies the delivery OTP. For both verification calls, send a six-digit string.

```json
{ "otp": "123456" }
```

An incorrect OTP returns `400`. An expired or unavailable OTP or a task that cannot make the requested transition returns `409`. If a cash collection retry finds that cash was already recorded for the order, it returns the existing receipt.

### Delivery order

Successful order mutations return `status: "success"`, `message: "Request successful"`, and the delivery order in `data`. For task list requests, each `data.items` entry uses the same shape. This example shows an assigned COD order after pickup.

```json
{
  "order_id": "000000000000000000000012",
  "order_number": "OK17985168000001234",
  "status": "out_for_delivery",
  "customer": { "name": "Test Customer", "phone": "+12025550111" },
  "delivery_address": {
    "recipient_name": "Test Customer",
    "phone": "+12025550111",
    "address": "1 Test Avenue",
    "location": { "type": "Point", "coordinates": [77.5946, 12.9716] }
  },
  "shop_orders": [
    {
      "shop_order_id": "000000000000000000000013",
      "shop_id": "000000000000000000000005",
      "status": "out_for_delivery",
      "shop": {
        "shop_name": "Test Shop",
        "shop_address": "2 Test Avenue",
        "location": { "type": "Point", "coordinates": [77.59, 12.97] }
      },
      "items": [
        {
          "seller_product_id": "000000000000000000000007",
          "variant_id": "000000000000000000000011",
          "product_type": "individual",
          "product_name": "Rice",
          "variant_label": "1 kg",
          "unit_price": 100,
          "quantity": 1,
          "line_total": 100
        }
      ],
      "items_total": 100,
      "timeline": [
        { "status": "out_for_delivery", "at": "2026-12-29T06:00:00.000Z" }
      ]
    }
  ],
  "payment_method": "cod",
  "payment_status": "pending",
  "payable_amount": 100,
  "assigned_at": "2026-12-29T05:45:00.000Z",
  "earning_amount": 30
}
```

Coordinates are ordered `[longitude, latitude]`. `payable_amount` is present once the order is assigned. `assigned_at`, `delivered_at`, and `earning_amount` appear when recorded. `payment_method` is `cod` or `online`.

### Paginated delivery orders

`page` defaults to `1`. `limit` defaults to `20` and accepts integers from `1` to `100`. `pagination.total` counts all matching orders. The empty result is:

```json
{
  "status": "success",
  "message": "Request successful",
  "data": {
    "items": [],
    "pagination": { "page": 1, "limit": 20, "total": 0, "total_pages": 0 }
  }
}
```

### Payment receipt

```json
{
  "status": "success",
  "message": "Payment collected",
  "data": {
    "_id": "000000000000000000000017",
    "order_id": "000000000000000000000012",
    "method": "cod",
    "amount": 100,
    "currency": "INR",
    "status": "paid",
    "paid_via": "delivery_partner_cash",
    "paid_at": "2026-12-29T07:00:00.000Z"
  }
}
```

## Earnings by date

`GET /orders/delivery/earnings-by-date`

Returns the authenticated partner's recorded earnings, one entry per completed order, newest first. The endpoint accepts query parameters only.

| Query parameter | Required | Description |
| --- | --- | --- |
| `date` | No | Calendar date in `YYYY-MM-DD` format, using Asia/Kolkata. Omit it for all-time earnings. |
| `page` | No | Integer starting at `1`. Default `1`. |
| `limit` | No | Integer from `1` to `100`. Default `20`. |

**Example URL** — `GET /orders/delivery/earnings-by-date?date=2026-12-29&limit=1`

**Response · 200**

```json
{
  "status": "success",
  "message": "Request successful",
  "data": {
    "items": [
      { "order_id": "000000000000000000000012", "amount": 30 }
    ],
    "pagination": { "page": 1, "limit": 1, "total": 2, "total_pages": 2 },
    "total": 50
  }
}
```

`amount` is the recorded INR earning for one order. `data.total` sums all matching earnings across pages. `data.pagination.total` counts the matching orders. With no matches, the API returns an empty `items` array and zero for both totals. An invalid date returns `400`. The retired `GET /orders/delivery/earnings` URL returns `404`.

## Error responses

Errors use `status: "fail"` and `data: null`. Invalid or missing backend credentials return `401`. Authenticated users with another role receive `403` on delivery-partner-only routes. Invalid parameters return `400`.

```json
{
  "status": "fail",
  "message": "Invalid earnings date",
  "data": null
}
```
