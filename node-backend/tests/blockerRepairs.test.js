const test = require("node:test");
const assert = require("node:assert/strict");
const { createBackgroundWorker } = require("../services/backgroundWorker");
const { createMonteCarloService } = require("../features/strategyLab/services/monteCarloService");
const { buildWalkForwardSummary } = require("../features/strategyLab/services/walkForwardService");
const { createAiService } = require("../features/ai/services/ai.service");
const { createNoopAiInvocationStore } = require("../features/ai/services/ai.invocationStore");

test("protection runs repeatedly while research is stalled, with bounded user concurrency", async () => {
  let release; const stalled = new Promise((resolve) => { release = resolve; });
  let protectedCount = 0; let active = 0; let peak = 0;
  const worker = createBackgroundWorker({
    prisma: { run: (fn) => fn({ user: { findMany: async () => [{ id: "a" }, { id: "b" }, { id: "c" }] } }) },
    leaseService: { withLease: (_key, work) => work() }, concurrency: 2,
    processProtection: async () => { active++; peak = Math.max(peak, active); await new Promise(setImmediate); protectedCount++; active--; },
    processResearch: () => stalled,
    processAlerts: async () => {}, processAutomation: async () => {}, evaluateValidation: async () => {},
    recoverSchedulers: async () => {}, recoverScanJobs: async () => {},
  });
  const research = worker.runLane("research");
  try {
    await worker.runLane("protection"); await worker.runLane("protection");
    assert.equal(protectedCount, 6); assert.equal(peak, 2);
    assert.equal(worker.diagnostics().research.running, true);
  } finally { release(); await research; await worker.stop(); }
});

test("Monte Carlo rejects invalid stress assumptions before database access", async () => {
  const service = createMonteCarloService({ prisma: { run: () => { throw new Error("Database should not be called"); } } });
  for (const options of [{ slippagePct: -1 }, { slippagePct: "abc" }, { partialFillProbability: 1.1 }, { partialFillProbability: -0.1 }]) {
    assert.throws(() => service.runSimulation([0], () => 0.5, options), /must be/);
    await assert.rejects(service.runMonteCarloStress({ userId: "u", experimentId: "e", body: options }), /must be/);
  }
  for (const simulationCount of ["abc", -1, Infinity, 100.5, 1001]) await assert.rejects(service.runMonteCarloStress({ userId: "u", body: { simulationCount } }), /simulationCount/);
  assert.equal(service.runSimulation([0], () => 0.5, { slippagePct: 0, partialFillProbability: 0 }).returnPct, 0);
});

test("walk-forward compounds disjoint windows and leaves unmeasured path metrics null", () => {
  const result = buildWalkForwardSummary({ mode: "ANCHORED", segments: [
    { phase: "TEST", returnPct: 100 }, { phase: "TEST", returnPct: -50 },
  ] });
  assert.equal(result.summary.oosReturn, 0);
  assert.equal(result.summary.meanOosWindowReturn, 25);
  assert.equal(result.summary.oosSharpe, null);
  assert.equal(result.summary.oosDrawdown, null);
  assert.equal(result.summary.stabilityScore, 0);
  assert.throws(() => buildWalkForwardSummary({ segments: [
    { phase: "TEST", returnPct: 1, startDate: "2025-01-01", endDate: "2025-02-01" },
    { phase: "TEST", returnPct: 2, startDate: "2025-01-31", endDate: "2025-03-01" },
  ] }), /non-overlapping/);
});

test("AI settles billed usage even when output fails validation and caps retries", async () => {
  const store = createNoopAiInvocationStore(); const calls = [];
  store.budgetCoordinator = {
    reserve: async (input) => { calls.push(["reserve", input]); return { id: "reservation" }; },
    settle: async (_id, usage) => calls.push(["settle", usage]),
    unknown: async () => calls.push(["unknown"]),
  };
  const service = createAiService({ invocationStore: store, client: {
    countInputTokens: async () => 100,
    requestStructuredOutput: async ({ modelConfig }) => {
      assert.equal(modelConfig.maxRetries, 0); assert.equal(modelConfig.maxOutputTokens, 2048);
      return { model: "test", output: {}, usage: { total_tokens: 120, input_tokens: 100, output_tokens: 20 } };
    },
  } });
  await assert.rejects(service.execute({ userId: "u", featureType: "test", payload: {},
    promptTemplate: { type: "inline", template: "Return {{contextJson}}" },
    outputSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] },
  }), /missing required/);
  assert.deepEqual(calls.map(([name]) => name), ["reserve", "settle"]);
  assert.equal(calls[1][1].tokens, 120);
  assert.equal(store._records[0].budgetReservationId, "reservation");
});

test("Moomoo protected entry fails before calling the broker bridge", async () => {
  const createMoomooAdapter = require("../features/broker/adapters/moomoo/moomooAdapter");
  let called = false;
  const adapter = createMoomooAdapter({ bridgeRunner: async () => { called = true; } });
  await assert.rejects(adapter.placeOrder("u", { symbol: "AAPL", side: "BUY", quantity: 1, stopLoss: 95 }), /cannot attach linked protective/);
  assert.equal(called, false);
  const capabilities = await adapter.getCapabilities("u");
  assert.equal(capabilities.supports.protectiveOrders.supported, false);
});

test("input token preflight uses the same instructions and structured input", async () => {
  const { createOpenAIClient } = require("../features/ai/services/ai.client");
  let captured;
  const client = createOpenAIClient({ apiKey: "test-only", fetchImpl: async (url, input) => {
    captured = { url, body: JSON.parse(input.body) };
    return { ok: true, json: async () => ({ input_tokens: 123 }) };
  } });
  assert.equal(await client.countInputTokens({ instructions: "Return JSON", input: { symbol: "TEST" }, modelConfig: { model: "test-model" } }), 123);
  assert.ok(captured.url.endsWith("/responses/input_tokens"));
  assert.equal(captured.body.instructions, "Return JSON");
  assert.deepEqual(JSON.parse(captured.body.input), { symbol: "TEST" });
});

test("IBKR exposes guarded modification and forwards native protection", async () => {
  const createIbkrAdapter = require("../features/broker/adapters/ibkrAdapter");
  const calls = [];
  const adapter = createIbkrAdapter({
    readUserIbkrConfig: async () => ({ mode: "paper", executionMode: "PAPER_BROKER", clientId: 11 }),
    buildIbkrConfig: (input) => input,
    getIbkrStatus: () => ({ status: "CONNECTED" }),
    runIbkrBrokerAction: async (_config, action, order) => {
      calls.push({ action, order });
      return { success: true, protectionMode: "BROKER_NATIVE", protectionStatus: "ACKNOWLEDGED",
        order: { brokerOrderId: "10", status: "Submitted" },
        protectiveOrders: [{ status: "PreSubmitted", side: "SELL", quantity: 1, parentId: 10, orderType: "STP" }],
        available: true, paperConfirmed: true, accountMode: "paper", managedAccounts: ["DU1"], positions: [], openOrders: [] };
    },
  });
  await adapter.modifyOrder("u", { brokerOrderId: "10", quantity: 3 });
  assert.equal(calls.at(-1).action, "modify-order");
  assert.equal(calls.at(-1).order.brokerOrderId, "10");
  await assert.rejects(adapter.placeOrder("u", { side: "BUY", quantity: 1 }), /protective stop/);
  await adapter.placeOrder("u", { side: "BUY", quantity: 1, stop_loss: 95, take_profit: 120 });
  assert.equal(calls.at(-1).order.stop_loss, 95);
  assert.equal((await adapter.getCapabilities("u")).supports.protectiveOrders.supported, true);
});

test("unknown AI provider outcome retains its reservation and releases the local gate", async () => {
  const store = createNoopAiInvocationStore(); let unknown = 0;
  store.budgetCoordinator = {
    reserve: async () => ({ id: "unknown" }), settle: async () => { throw new Error("Must not settle without usage"); },
    unknown: async () => { unknown++; },
  };
  const service = createAiService({ invocationStore: store, client: {
    countInputTokens: async () => 100,
    requestStructuredOutput: async () => { throw new Error("Connection lost after dispatch"); },
  } });
  await assert.rejects(service.execute({ userId: "u", featureType: "test", payload: {},
    promptTemplate: { type: "inline", template: "Return {{contextJson}}" }, outputSchema: { type: "object", properties: {} },
  }), /Connection lost/);
  assert.equal(unknown, 1);
  assert.equal(service.getGovernanceSnapshot().concurrency.globalActive, 0);
});

test("equal annual growth has no walk-forward decay across unequal windows", () => {
  const segment = (phase, startDate, endDate) => {
    const days = (Date.parse(endDate) - Date.parse(startDate)) / 86400000;
    const returnPct = (1.1 ** (days / 365.25) - 1) * 100;
    return { phase, startDate, endDate, returnPct, tradeCount: 10,
      metrics: { initial_cash: 100, equity_curve: [{ equity: 100 }, { equity: 100 + returnPct }] } };
  };
  const { summary } = buildWalkForwardSummary({ segments: [
    segment("TRAIN", "2020-01-01", "2022-12-31"), segment("VALIDATE", "2023-01-01", "2023-12-31"),
    segment("TEST", "2024-01-01", "2024-12-31"),
  ] });
  assert.ok(Math.abs(summary.returnDecay) < 1e-10);
  assert.ok(Math.abs(summary.inSampleAnnualizedReturn - 10) < 1e-10);
  assert.equal(summary.rating, "Stable");
  assert.equal(summary.comparisonBasis, "ANNUALIZED_WINDOW_RETURNS");
});

test("IBKR adapter rejects a success flag without acknowledged protective children", async () => {
  const createIbkrAdapter = require("../features/broker/adapters/ibkrAdapter");
  const adapter = createIbkrAdapter({
    readUserIbkrConfig: async () => ({ mode: "paper", executionMode: "PAPER_BROKER" }),
    getIbkrStatus: () => ({ status: "CONNECTED" }),
    runIbkrBrokerAction: async (_config, action) => action === "account-summary"
      ? { success: true, available: true, paperConfirmed: true, accountMode: "paper", positions: [] }
      : { success: true, order: { brokerOrderId: "10" }, protectionMode: "BROKER_NATIVE", protectionStatus: "ACKNOWLEDGED",
          protectiveOrders: [{ status: "Inactive", orderType: "STP", side: "SELL", parentId: 10, quantity: 1 }] },
  });
  await assert.rejects(adapter.placeOrder("u", { side: "BUY", quantity: 1, stop_loss: 95 }), (error) => {
    assert.match(error.message, /not acknowledged/);
    assert.equal(error.details.order.brokerOrderId, "10"); return true;
  });
});
