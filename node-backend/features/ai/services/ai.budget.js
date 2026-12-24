const crypto = require("node:crypto");
function denied(message) { const error = new Error(message); error.statusCode = 429; error.code = "AI_BUDGET_OR_CONCURRENCY_LIMIT"; return error; }
// All backend instances reserve before dispatch. Expired/unknown requests retain
// their conservative charge until the UTC day ends; process death cannot erase spend.
function createAiBudgetCoordinator({ prisma }) {
  async function reserve({ userId, featureType, tokens, costUsd, limits, ttlMs = 150_000 }) {
    if (!userId) throw new Error("AI budget reservations require an authenticated user.");
    if (!Number.isInteger(tokens) || tokens <= 0 || !Number.isFinite(costUsd) || costUsd < 0) throw new Error("Invalid AI budget reservation.");
    return prisma.run((db) => db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ai-budget-coordinator'))`;
      const now = new Date(); const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      const activeWhere = { status: { in: ["RESERVED", "UNKNOWN"] }, expiresAt: { gt: now } };
      const [globalCount, userCount, reservations, legacy] = await Promise.all([
        tx.aiBudgetReservation.count({ where: activeWhere }),
        tx.aiBudgetReservation.count({ where: { ...activeWhere, userId } }),
        tx.aiBudgetReservation.groupBy({ by: ["featureType"], where: { userId, day }, _sum: { tokens: true, costUsd: true } }),
        tx.aiInvocation.groupBy({ by: ["featureType"], where: { userId, budgetReservationId: null, createdAt: { gte: day } }, _sum: { totalTokens: true, estimatedCostUsd: true } }),
      ]);
      if (globalCount >= limits.maxConcurrentRequestsGlobal || userCount >= limits.maxConcurrentRequestsPerUser) throw denied("AI concurrency limit reached.");
      const rows = [...reservations.map((row) => ({ tokens: Number(row._sum.tokens || 0), cost: Number(row._sum.costUsd || 0), featureType: row.featureType })),
        ...legacy.map((row) => ({ tokens: Number(row._sum.totalTokens || 0), cost: Number(row._sum.estimatedCostUsd || 0), featureType: row.featureType }))];
      function check(items, tokenLimit, costLimit) {
        if (items.reduce((sum, row) => sum + row.tokens, 0) + tokens > tokenLimit || items.reduce((sum, row) => sum + row.cost, 0) + costUsd > costLimit + 1e-8) throw denied("AI request would exceed the daily reserved budget.");
      }
      check(rows, limits.dailyTokenLimitPerUser, limits.dailyCostLimitPerUser);
      const feature = limits.featureDailyBudgets?.[featureType];
      if (feature) check(rows.filter((row) => row.featureType === featureType), feature.tokenLimit, feature.costLimit);
      return tx.aiBudgetReservation.create({ data: { id: crypto.randomUUID(), userId, featureType, day, tokens, costUsd, expiresAt: new Date(now.getTime() + ttlMs) } });
    }));
  }
  async function settle(reservation, { tokens, costUsd }) {
    if (!Number.isFinite(tokens) || tokens < 0 || !Number.isFinite(costUsd) || costUsd < 0) throw new Error("Invalid AI usage settlement.");
    return prisma.run((db) => db.aiBudgetReservation.updateMany({ where: { id: reservation.id, status: "RESERVED" }, data: { tokens: Math.ceil(tokens), costUsd, status: "SETTLED" } }));
  }
  async function unknown(reservation) {
    return prisma.run((db) => db.aiBudgetReservation.updateMany({ where: { id: reservation.id, status: "RESERVED" }, data: { status: "UNKNOWN" } }));
  }
  return { reserve, settle, unknown };
}
module.exports = { createAiBudgetCoordinator };
