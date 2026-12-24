const { createRedisRateStore } = require("../features/subscriptions/redisRateStore");
const { ipKeyGenerator, rateLimit } = require("express-rate-limit");

function aiRateLimitHandler(req, res) {
  res.status(429).json({
    code: "USAGE_LIMIT_EXCEEDED",
    error: "AI request limit reached. Please try again shortly.",
    requestId: req.requestId || null,
  });
}

function createAiRateLimiter({ limit = 30, windowMs = 60 * 1000, scope = "ai-user" } = {}) {
  const store = createRedisRateStore(scope);
  return rateLimit({
    ...(store && { store }),
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => req.user?.id || ipKeyGenerator(req.ip),
    handler: aiRateLimitHandler,
  });
}

function createInternalAiRateLimiter({ limit = 300 } = {}) {
  return createAiRateLimiter({ limit, scope: "ai-internal" });
}

module.exports = {
  createAiRateLimiter,
  createInternalAiRateLimiter,
};
