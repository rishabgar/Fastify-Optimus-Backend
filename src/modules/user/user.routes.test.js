import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "../../../app.js";
import { createUserService } from "./user.service.js";

test("PATCH /users/me updates only the authenticated user's profile", async (t) => {
  const calls = [];
  const userService = createUserService({ repository: {
    async updateProfileById(id, updates) {
      calls.push({ id, updates });
      return { _id: id };
    },
  } });
  const authService = { async loginAdmin() { return { user_id: "user-1", role: "customer" }; } };
  const app = buildApp({ connectDatabase: false, userService, authService });
  t.after(() => app.close());
  const login = await app.inject({ method: "POST", url: "/auth/admin/login", payload: { user_email: "user@example.com", password: "secret123" } });
  const headers = { authorization: `Bearer ${login.json().data.token}` };
  const response = await app.inject({ method: "PATCH", url: "/users/me", headers, payload: { first_name: " Jane ", profile_image: " https://example.com/photo.jpg " } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: "success", message: "User updated successfully", data: {} });
  assert.deepEqual(calls, [{ id: "user-1", updates: { first_name: "Jane", profile_image: "https://example.com/photo.jpg" } }]);
  for (const payload of [{}, { first_name: "   " }, { user_type: "admin" }, { user_phone_no: "+919999999999" }, { profile_image: null }]) {
    const invalid = await app.inject({ method: "PATCH", url: "/users/me", headers, payload });
    assert.equal(invalid.statusCode, 400);
  }
  assert.equal(calls.length, 1);
  const unauthenticated = await app.inject({ method: "PATCH", url: "/users/me", payload: { first_name: "Jane" } });
  assert.equal(unauthenticated.statusCode, 401);
});

test("profile update reports a missing or deleted user", async () => {
  const service = createUserService({ repository: { async updateProfileById() { return null; } } });
  await assert.rejects(service.updateProfile("user-1", { first_name: "Jane" }), { statusCode: 404, message: "User not found" });
});

test("GET /users/me returns the authenticated user's profile", async (t) => {
  const userService = {
    async getProfile(userId) {
      assert.equal(userId, "user-1");
      return {
        user_id: userId,
        first_name: "Jane",
        user_type: "customer",
        user_phone_no: "+919999999999",
        saved_addresses: [
          {
            address: "1 Market Street",
            coordinates: [77.5946, 12.9716],
            is_default: true,
          },
        ],
      };
    },
  };
  const authService = {
    async loginAdmin() {
      return { user_id: "user-1", role: "customer" };
    },
  };
  const app = buildApp({ connectDatabase: false, userService, authService });
  t.after(() => app.close());

  const loginResponse = await app.inject({
    method: "POST",
    url: "/auth/admin/login",
    payload: { user_email: "user@example.com", password: "secret123" },
  });
  const token = loginResponse.json().data.token;
  const response = await app.inject({
    method: "GET",
    url: "/users/me",
    headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    status: "success",
    message: "Request successful",
    data: {
      user_id: "user-1",
      first_name: "Jane",
      user_type: "customer",
      user_phone_no: "+919999999999",
      saved_addresses: [
        {
          address: "1 Market Street",
          coordinates: [77.5946, 12.9716],
          is_default: true,
        },
      ],
    },
  });
});

test("GET /users/me requires authentication", async (t) => {
  const app = buildApp({ connectDatabase: false, userService: {} });
  t.after(() => app.close());

  const response = await app.inject({ method: "GET", url: "/users/me" });
  assert.equal(response.statusCode, 401);
});

test("DELETE /users/me soft deletes the authenticated user", async (t) => {
  const userService = {
    async softDelete(userId) {
      assert.equal(userId, "user-1");
      return { user_id: userId, is_deleted: true };
    },
  };
  const authService = {
    async loginAdmin() {
      return { user_id: "user-1", role: "customer" };
    },
  };
  const app = buildApp({ connectDatabase: false, userService, authService });
  t.after(() => app.close());

  const loginResponse = await app.inject({
    method: "POST",
    url: "/auth/admin/login",
    payload: { user_email: "user@example.com", password: "secret123" },
  });
  const token = loginResponse.json().data.token;
  const response = await app.inject({
    method: "DELETE",
    url: "/users/me",
    headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    status: "success",
    message: "User deleted successfully",
    data: { user_id: "user-1", is_deleted: true },
  });
});

test("DELETE /users/me requires authentication", async (t) => {
  const app = buildApp({ connectDatabase: false, userService: {} });
  t.after(() => app.close());

  const response = await app.inject({ method: "DELETE", url: "/users/me" });
  assert.equal(response.statusCode, 401);
});
