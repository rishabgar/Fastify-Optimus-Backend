export function registerSellerSettlementWorker(app, services) {
  let timer;
  let current;
  let closing = false;
  function run() {
    if (current || closing) return;
    current = (async () => {
      for (const service of services) {
        for (let index = 0; index < 10 && !closing; index += 1) {
          const processed = await service.runNext((err, recordId) => app.log.error({ err, recordId }, "Seller settlement work failed"));
          if (!processed) break;
        }
      }
    })().catch((err) => app.log.error({ err }, "Seller settlement worker failed")).finally(() => { current = undefined; });
  }
  app.addHook("onReady", async () => {
    timer = setInterval(run, 30_000);
    timer.unref();
    run();
  });
  app.addHook("onClose", async () => {
    closing = true;
    clearInterval(timer);
    await current;
  });
}
