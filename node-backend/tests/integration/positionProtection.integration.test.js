const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const connection = process.env.INTEGRATION_DATABASE_URL;
test("persisted protective exit resizes after a partial manual close", { skip: !connection }, async () => {
  process.env.DATABASE_URL = connection;
  const prisma = require("../../services/prisma");
  const { createPositionProtectionService } = require("../../features/automation/services/positionProtection.service");
  const { createRuntimeLeaseService } = require("../../services/runtimeLease");
  const { getRequestOrderPayload } = require("../../features/approvals/services/approvalRecords.service")({});
  const user = await prisma.user.create({ data: { name: "Protection fixture", email: `${crypto.randomUUID()}@example.invalid`, passwordHash: "LOGIN_DISABLED" } });
  let quantity = 2; const attempts = [];
  const service = createPositionProtectionService({ prisma, leaseService: createRuntimeLeaseService({ prisma }),
    getPortfolioForUser: async () => ({ ledgerState: { positions: { TEST: { symbol: "TEST", quantity, avg_price: 100, stop_loss: 95, entry_execution_id: "entry" } } } }),
    getQuote: async () => ({ quote: { last: 90 }, lastUpdated: new Date().toISOString() }),
    readUserSetting: async () => ({ execution_mode: "FULL_AUTOMATION" }),
    readResolvedBrokerConfig: async () => ({ provider: "INTERNAL_PAPER" }),
    runPaperOrder: async (order) => { attempts.push(order.quantity); assert.ok(order.quantity <= quantity); return { filled: attempts.length > 1 }; },
    persistPaperExecutionResult: async (_userId, id) => { await prisma.approvalRequest.update({ where: { id }, data: { status: "EXECUTED" } }); quantity = 0; },
    getRequestOrderPayload, appendMark: async () => {},
  });
  try {
    await service.processUser(user.id); quantity = 1;
    const outcome = await service.processUser(user.id);
    assert.equal(outcome[0].error, undefined);
    const approvals = await prisma.approvalRequest.findMany({ where: { userId: user.id } });
    assert.equal(approvals.length, 1); assert.equal(approvals[0].quantity, 1); assert.equal(approvals[0].status, "EXECUTED");
    assert.deepEqual(attempts, [2, 1]);
    await service.processUser(user.id); assert.deepEqual(attempts, [2, 1]);
  } finally { await prisma.user.delete({ where: { id: user.id } }); await prisma.$disconnect(); }
});
