const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const connection = process.env.INTEGRATION_DATABASE_URL;

test("PostgreSQL serializes fills, broker submissions and expiring worker leases", { skip: !connection }, async () => {
  // Never use the application DATABASE_URL implicitly for destructive test cleanup.
  process.env.DATABASE_URL = connection;
  const prisma = require("../../services/prisma");
  const ledger = require("../../repositories/transactionLedgerRepository");
  const { appendPaperExecution, reconstructPortfolio } = require("../../services/portfolioLedgerService");
  const { createRuntimeLeaseService } = require("../../services/runtimeLease");
  const user = await prisma.user.create({ data: { name: "Integration fixture", email: `${crypto.randomUUID()}@example.invalid`, passwordHash: "LOGIN_DISABLED" } });
  try {
    await prisma.$transaction((tx) => ledger.appendEvents(tx, user.id, [{ eventType: "CASH_DEPOSIT", cashDelta: 150 }]));
    const fill = (id) => prisma.$transaction((tx) => appendPaperExecution(tx, user.id, { trade: { symbol: "TEST", side: "BUY", quantity: 1, fill_price: 100 }, executionId: id }));
    const fills = await Promise.allSettled([fill("fill-a"), fill("fill-b")]);
    assert.equal(fills.filter((item) => item.status === "fulfilled").length, 1);
    assert.equal(reconstructPortfolio(await ledger.listEvents(prisma, user.id)).cash, 50);
    assert.equal((await ledger.verifyHashChain(prisma, user.id)).valid, true);
    const { getPortfolioForUser } = require("../../services/portfolioLedgerService");
    assert.equal((await getPortfolioForUser(user.id)).ledgerState.cash, 50);
    assert.equal((await getPortfolioForUser(user.id)).ledgerState.cash, 50);
    const approval = await prisma.approvalRequest.create({ data: { userId: user.id, symbol: "TEST", side: "BUY", quantity: 1, entryPrice: 100 } });
    const makeOrder = (id) => prisma.brokerOrder.create({ data: { userId: user.id, approvalId: approval.id, activeApprovalKey: `${user.id}:${approval.id}`, clientOrderId: id, broker: "IBKR", mode: "PAPER_BROKER", symbol: "TEST", side: "BUY", orderType: "MARKET", quantity: 1, status: "PENDING_SUBMISSION", lastUpdatedAt: new Date() } });
    const submissions = await Promise.allSettled([makeOrder("a"), makeOrder("b")]);
    assert.equal(submissions.filter((item) => item.status === "fulfilled").length, 1);
    const leases = createRuntimeLeaseService({ prisma, ttlMs: 1000 });
    const key = `integration:${user.id}`;
    const acquired = await Promise.all([leases.acquire(key), leases.acquire(key)]);
    assert.equal(acquired.filter(Boolean).length, 1);
    await leases.release(acquired.find(Boolean));
    const next = await leases.acquire(key);
    assert.ok(next);
    await leases.release(acquired.find(Boolean));
    assert.equal(await leases.acquire(key), null, "an old token cannot release the new owner");
    await leases.release(next);
  } finally { // Ledger fixtures are intentionally immutable. Run against an expendable integration database.
    await prisma.$disconnect(); }
});
