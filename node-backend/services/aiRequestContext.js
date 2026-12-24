const { AsyncLocalStorage } = require("node:async_hooks");

const storage = new AsyncLocalStorage();

function aiRequestContextMiddleware(req, _res, next) {
  const path = String(req.originalUrl || req.url || "").split("?")[0];
  const key = req.get?.("Idempotency-Key");
  storage.run({
    requestId: req.requestId || null,
    ...(key && /^[\w.:-]{1,128}$/.test(key) && { idempotencyKey: key }),
    endpoint: `${String(req.method || "").toUpperCase()} ${path}`.trim(),
  }, next);
}

function getAiRequestContext() {
  return storage.getStore() || {};
}

module.exports = {
  aiRequestContextMiddleware,
  getAiRequestContext,
};
