import { requireAuthenticated } from "../../shared/http/auth-guards.js";
import { createUserController } from "./user.controller.js";
import {
  getUserProfileResponseSchema,
  softDeleteUserResponseSchema,
  updateUserProfileSchema,
} from "./user.schema.js";

export default async function userRoutes(app, { service }) {
  const controller = createUserController(service);

  app.patch(
    "/users/me",
    {
      onRequest: requireAuthenticated,
      schema: { body: updateUserProfileSchema },
    },
    controller.updateProfile,
  );

  app.get(
    "/users/me",
    {
      onRequest: requireAuthenticated,
      schema: { response: { 200: getUserProfileResponseSchema } },
    },
    controller.getProfile,
  );

  app.delete(
    "/users/me",
    {
      onRequest: requireAuthenticated,
      schema: { response: { 200: softDeleteUserResponseSchema } },
    },
    controller.softDelete,
  );
}
