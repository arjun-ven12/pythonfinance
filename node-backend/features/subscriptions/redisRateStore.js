const { Redis } = require("@upstash/redis");

const increment = `
local count = redis.call("INCR", KEYS[1])
if count == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end
return {count, redis.call("PTTL", KEYS[1])}
`;
const decrement = `
if tonumber(redis.call("GET", KEYS[1]) or "0") > 0 then redis.call("DECR", KEYS[1]) end
`;

function createRedisRateStore(scope, env = process.env) {
  if (env.REDIS_ENABLED !== "true" || !env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) return undefined;
  const redis = new Redis({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN });
  const prefix = `quant:rate-limit:${scope}:`;
  let windowMs;
  return {
    prefix,
    init: (options) => { windowMs = options.windowMs; },
    async increment(key) {
      const [totalHits, ttl] = await redis.eval(increment, [prefix + key], [windowMs]);
      return { totalHits, resetTime: new Date(Date.now() + ttl) };
    },
    decrement: (key) => redis.eval(decrement, [prefix + key], []),
    resetKey: (key) => redis.del(prefix + key),
  };
}

module.exports = { createRedisRateStore };
