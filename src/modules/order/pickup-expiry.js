export function registerPickupExpiry(app, service) {
  const setting = process.env.ORDER_PICKUP_TIMEOUT_MINUTES;
  if (!setting) return;
  const timeoutMs = Number(setting) * 60_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 60_000) {
    throw new Error("ORDER_PICKUP_TIMEOUT_MINUTES must be at least one minute");
  }

  const stop = new AbortController();
  let timer;
  let sweep;
  const run = () => {
    if (sweep) return;
    sweep = service.expireUnpickedOrders(new Date(Date.now() - timeoutMs), {
      signal: stop.signal,
      onError: (err, orderId) => app.log.error({ err, orderId }, "Could not expire unpicked order"),
    })
      .catch((err) => app.log.error({ err }, "Order pickup expiry sweep failed"))
      .finally(() => { sweep = undefined; });
  };

  app.addHook("onReady", async () => {
    timer = setInterval(run, 60_000);
    timer.unref();
    run();
  });
  app.addHook("onClose", async () => {
    clearInterval(timer);
    stop.abort();
    await sweep;
  });
}
