const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const connection = process.env.INTEGRATION_DATABASE_URL;
test("independent AI workers share atomic budget and concurrency reservations", { skip: !connection }, async () => {
  process.env.DATABASE_URL = connection;
  const prisma = require("../../services/prisma");
  const { createAiBudgetCoordinator } = require("../../features/ai/services/ai.budget");
  const a = createAiBudgetCoordinator({ prisma }); const b = createAiBudgetCoordinator({ prisma });
  const user = await prisma.user.create({ data: { name: "Budget fixture", email: `${crypto.randomUUID()}@example.invalid`, passwordHash: "LOGIN_DISABLED" } });
  const other = await prisma.user.create({ data: { name: "Other budget fixture", email: `${crypto.randomUUID()}@example.invalid`, passwordHash: "LOGIN_DISABLED" } });
  const limits = { maxConcurrentRequestsGlobal: 100, maxConcurrentRequestsPerUser: 1, dailyTokenLimitPerUser: 1000, dailyCostLimitPerUser: 1, featureDailyBudgets: { chat: { tokenLimit: 1000, costLimit: 1 } } };
  const input = { userId: user.id, featureType: "chat", tokens: 800, costUsd: 0.5, limits };
  try {
    const attempts = await Promise.allSettled([a.reserve(input), b.reserve(input)]);
    assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 1);
    const reservation = attempts.find((result) => result.status === "fulfilled").value;
    await a.settle(reservation, { tokens: 300, costUsd: 0.2 });
    await assert.rejects(b.reserve(input), /daily reserved budget/);
    const next = await b.reserve({ ...input, tokens: 600 });
    await b.unknown(next);
    await prisma.aiBudgetReservation.update({ where: { id: next.id }, data: { expiresAt: new Date(0) } });
    await assert.rejects(a.reserve({ ...input, tokens: 200 }), /daily reserved budget/);
    const globalAttempts = await Promise.allSettled([
      a.reserve({ ...input, tokens: 100, costUsd: 0.01, limits: { ...limits, maxConcurrentRequestsGlobal: 1 } }),
      b.reserve({ ...input, userId: other.id, tokens: 100, costUsd: 0.01, limits: { ...limits, maxConcurrentRequestsGlobal: 1 } }),
    ]);
    assert.equal(globalAttempts.filter((item) => item.status === "fulfilled").length, 1);
    await a.settle(globalAttempts.find((item) => item.status === "fulfilled").value, { tokens: 0, costUsd: 0 });
    await prisma.aiInvocation.create({ data: { userId: other.id, featureType: "chat", inputHash: "legacy", status: "SUCCESS", totalTokens: 900, estimatedCostUsd: 0.1 } });
    await assert.rejects(b.reserve({ ...input, userId: other.id, tokens: 200 }), /daily reserved budget/);
    // Legacy usage is included, and reservations fail closed on a missing database.
    const broken = createAiBudgetCoordinator({ prisma: { run: async () => { throw new Error("Database unavailable"); } } });
    await assert.rejects(broken.reserve(input), /Database unavailable/);
  } finally {
    await prisma.user.delete({ where: { id: other.id } });
    await prisma.user.delete({ where: { id: user.id } }); await prisma.$disconnect();
  }
});
