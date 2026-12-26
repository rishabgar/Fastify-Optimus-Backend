import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import Fastify from "fastify";
import fastifyJwt from "@fastify/jwt";
import { buildApp } from "../app.js";
import { createCashfreeClient } from "../src/modules/payment/cashfree.client.js";
import { HttpError } from "../src/shared/http/http-error.js";

const roles = ["customer", "seller", "admin", "delivery_partner"];

export async function startContractServer({ production = false, port = 0, onRoute } = {}) {
  process.env.CASHFREE_EASY_SPLIT_ENABLED = String(!production);
  process.env.CASHFREE_VENDOR_SETTLEMENT_SCHEDULE_ID = "1";
  delete process.env.CASHFREE_SPLIT_AFTER_PAYMENT_WINDOW_MINUTES;
  process.env.CASHFREE_REFUND_ADMIN_IDS = "000000000000000000000003";

  const jwtSecret = randomBytes(32).toString("hex");
  const signer = Fastify();
  await signer.register(fastifyJwt, { secret: jwtSecret });
  const tokens = Object.fromEntries(roles.map((role, index) => [
    `${role}_token`,
    signer.jwt.sign({ user_id: String(index + 1).padStart(24, "0"), role }, { expiresIn: "1h" }),
  ]));
  await signer.close();

  const cashfreeClient = createCashfreeClient({
    environment: "development",
    env: {
      CASHFREE_DEVELOPMENT_CLIENT_ID: "postman-local",
      CASHFREE_DEVELOPMENT_CLIENT_SECRET: randomBytes(32).toString("hex"),
    },
    fetcher: async () => { throw new Error("Provider calls are disabled in the contract server"); },
  });
  const app = buildApp({
    connectDatabase: false,
    environment: production ? "production" : "development",
    jwtSecret,
    cashfreeClient,
    firebaseProjectId: "postman-local",
  });
  if (onRoute) app.addHook("onRoute", onRoute);
  app.addHook("preHandler", async (request) => {
    const path = request.routeOptions.url;
    if (request.is404 || path === "/health" || path === "/payments/cashfree/webhook" || (production && path === "/shop/shops")) return;
    throw new HttpError(501, "This case reached a handler that requires a fixture backend");
  });
  const baseUrl = await app.listen({ host: "127.0.0.1", port });
  return { app, baseUrl, tokens };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2] === "production";
  const { app, baseUrl, tokens } = await startContractServer({
    production: mode,
    port: Number(process.argv[3] ?? (mode ? 3101 : 3100)),
  });
  console.log(JSON.stringify({ [mode ? "production_base_url" : "base_url"]: baseUrl, ...(mode ? {} : tokens) }));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => app.close());
}
