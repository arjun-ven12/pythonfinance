const test = require("node:test");
const assert = require("node:assert/strict");
const { createPositionProtectionService } = require("../features/automation/services/positionProtection.service");
function harness(mode, { failFirst = false, closeOnQuote = false } = {}) {
  let saved; let quantity = 2; let race = false; let created = 0;
  let fills = 0; const attempts = [];
  const service = createPositionProtectionService({
    prisma: { run: (fn) => fn({ approvalRequest: {
      findFirst: async ({ where }) => saved && where.status.in.includes(saved.status) ? saved : null,
      create: async ({ data }) => (saved = { id: `exit-${++created}`, ...data }),
      updateMany: async ({ where, data }) => {
        if (race) { saved.status = "EXECUTED"; return { count: 0 }; }
        assert.equal(where.status, saved.status); assert.equal(where.quantity, saved.quantity);
        Object.assign(saved, data); return { count: 1 };
      },
    } }) },
    leaseService: { withLease: (_key, fn) => fn(() => {}) },
    getPortfolioForUser: async () => ({ ledgerState: { positions: { TEST: { symbol: "TEST", quantity, avg_price: 100, stop_loss: 95, take_profit: 120, entry_execution_id: "entry" } } } }),
    getQuote: async () => { if (closeOnQuote) quantity = 0; return { quote: { last: 90 }, lastUpdated: new Date().toISOString() }; },
    readUserSetting: async () => ({ execution_mode: mode }),
    readResolvedBrokerConfig: async () => ({ provider: "INTERNAL_PAPER" }),
    runPaperOrder: async (order) => {
      attempts.push(order.quantity);
      assert.ok(order.quantity <= quantity, "protective order must fit current holdings");
      if (failFirst && attempts.length === 1) return { filled: false };
      fills++; return { filled: true };
    },
    persistPaperExecutionResult: async () => { saved.status = "EXECUTED"; quantity = 0; },
    getRequestOrderPayload: (approval) => approval, appendMark: async () => {},
  });
  return { service, attempts, getFills: () => fills, approval: () => saved,
    setQuantity: (value) => { quantity = value; }, raceExecution: () => { race = true; } };
}
test("automatic paper stop exits execute once", async () => {
  const { service, getFills } = harness("FULL_AUTOMATION");
  await service.processUser("user"); await service.processUser("user");
  assert.equal(getFills(), 1);
});
test("manual mode creates an exit approval without selling", async () => {
  const { service, getFills } = harness("MANUAL_APPROVAL");
  const result = await service.processUser("user");
  assert.equal(result[0].reason, "STOP_LOSS"); assert.equal(getFills(), 0);
});
test("automatic exit recovers after the holding shrinks between attempts", async () => {
  const h = harness("FULL_AUTOMATION", { failFirst: true });
  await h.service.processUser("user"); h.setQuantity(1);
  const outcome = await h.service.processUser("user");
  assert.deepEqual(h.attempts, [2, 1]); assert.equal(h.getFills(), 1);
  assert.equal(outcome[0].error, undefined);
});
test("pending human exit refreshes its remaining quantity", async () => {
  const h = harness("MANUAL_APPROVAL");
  await h.service.processUser("user"); h.setQuantity(1); await h.service.processUser("user");
  assert.equal(h.approval().quantity, 1); assert.equal(h.approval().status, "PENDING");
  assert.equal(h.getFills(), 0);
});
test("a position closed during quote loading cannot create an obsolete exit", async () => {
  const h = harness("FULL_AUTOMATION", { closeOnQuote: true });
  await h.service.processUser("user"); assert.equal(h.approval(), undefined); assert.equal(h.getFills(), 0);
});
test("refresh cannot overwrite an approval executed concurrently", async () => {
  const h = harness("FULL_AUTOMATION", { failFirst: true });
  await h.service.processUser("user"); h.setQuantity(1); h.raceExecution(); await h.service.processUser("user");
  assert.deepEqual(h.attempts, [2]); assert.equal(h.approval().status, "EXECUTED");
});
test("increasing a human-approved exit returns it for review", async () => {
  const h = harness("MANUAL_APPROVAL");
  await h.service.processUser("user"); h.approval().status = "APPROVED";
  h.setQuantity(3); await h.service.processUser("user");
  assert.equal(h.approval().quantity, 3); assert.equal(h.approval().status, "PENDING");
});
test("a partial human protective exit does not suppress protection of remaining shares", async () => {
  const h = harness("MANUAL_APPROVAL");
  await h.service.processUser("user");
  const previous = h.approval(); previous.status = "EXECUTED"; previous.quantity = 1;
  h.setQuantity(1); await h.service.processUser("user");
  assert.notEqual(h.approval().id, previous.id);
  assert.equal(h.approval().quantity, 1); assert.equal(h.approval().status, "PENDING");
  assert.equal(h.getFills(), 0);
});
