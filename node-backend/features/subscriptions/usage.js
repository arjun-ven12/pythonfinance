const { createHash, randomUUID } = require("node:crypto");
const { accessError, utcMonth } = require("./entitlements");

const ACTION_TTL_MS = 15 * 60_000;

function createUsage({ prisma, entitlements }) {
  async function locked(userId, work) {
    return prisma.run((db) => db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"subscription:" + userId}, 0))`;
      const context = await entitlements.context(tx, userId);
      return work(tx, context);
    }, { timeout: 15_000 }));
  }

  function limit(ctx, bucket, used, amount = 1) {
    const maximum = ctx.limits[bucket];
    if (!Number.isSafeInteger(maximum) || used + amount > maximum) {
      throw accessError("USAGE_LIMIT_EXCEEDED", { bucket, limit: maximum, used, requested: amount });
    }
  }

  async function createOwned(userId, feature, bucket, model, create) {
    return locked(userId, async (tx, ctx) => {
      entitlements.assertInContext(ctx, feature);
      limit(ctx, bucket, await tx[model].count({ where: { userId } }));
      return create(tx);
    });
  }

  function reserve(userId, feature, bucket, { requestKey = randomUUID(), inputHash = "", amount = 1 } = {}) {
    return locked(userId, async (tx, ctx) => {
      entitlements.assertInContext(ctx, feature);
      const existing = await tx.usageReservation.findUnique({
        where: { userId_bucket_requestKey: { userId, bucket, requestKey } },
      });
      if (existing && (existing.inputHash !== inputHash || existing.state === "COMMITTED" ||
        (existing.state === "RESERVED" && existing.expiresAt > ctx.now))) {
        throw accessError("DUPLICATE_REQUEST", { bucket });
      }

      const periodStart = utcMonth(ctx.now);
      const active = { state: "RESERVED", expiresAt: { gt: ctx.now } };
      if (bucket === "backtests") {
        limit(ctx, "concurrentBacktests", await tx.usageReservation.count({ where: { userId, bucket, ...active } }));
      }
      if (amount > 0) {
        const totals = await tx.usageReservation.aggregate({
          where: { userId, bucket, periodStart, OR: [{ state: "COMMITTED" }, active] },
          _sum: { amount: true },
        });
        limit(ctx, bucket, totals._sum.amount || 0, amount);
      }
      const id = randomUUID();
      const entry = { inputHash, periodStart, amount, expiresAt: new Date(ctx.now.getTime() + ACTION_TTL_MS), state: "RESERVED" };
      return tx.usageReservation.upsert({
        where: { userId_bucket_requestKey: { userId, bucket, requestKey } },
        create: { id, userId, bucket, requestKey, ...entry },
        update: { id, ...entry },
      });
    });
  }

  function finish(id, successful) {
    return prisma.run((db) => db.usageReservation.updateMany({
      where: { id, state: "RESERVED" },
      data: { state: successful ? "COMMITTED" : "RELEASED" },
    }));
  }

  function extend(id) {
    return prisma.run((db) => db.usageReservation.updateMany({
      where: { id, state: "RESERVED" }, data: { expiresAt: new Date(Date.now() + ACTION_TTL_MS) },
    }));
  }

  function job(feature, handler, { amount = () => 1, authorize = async () => {} } = {}) {
    return async (req, res, next) => {
      const requestKey = req.get("Idempotency-Key") || randomUUID();
      if (!/^[\w.:-]{1,128}$/.test(requestKey)) throw accessError("INVALID_REQUEST");
      const inputHash = createHash("sha256").update(JSON.stringify([req.path, req.body])).digest("hex");
      await authorize(req);
      const reservation = await reserve(req.user.id, feature, "backtests", { requestKey, inputHash, amount: amount(req) });
      const heartbeat = setInterval(() => {
        void extend(reservation.id).catch((error) => console.error("Could not renew backtest reservation", error.code || "STORE_ERROR"));
      }, 60_000);
      heartbeat.unref();
      try {
        await entitlements.assert(req.user.id, feature);
        await handler(req, res, next);
      } finally {
        clearInterval(heartbeat);
        await finish(reservation.id, res.statusCode < 400 && res.headersSent);
      }
    };
  }

  return { reserve, finish, job, createOwned, limit };
}

module.exports = { createUsage };
