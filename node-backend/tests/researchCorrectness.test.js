const test = require("node:test");
const assert = require("node:assert/strict");
const { createPortfolioSimulationService } = require("../features/strategyLab/services/portfolioSimulationService");
const { createMonteCarloService } = require("../features/strategyLab/services/monteCarloService");
const { runStrategyRobustness } = require("../features/strategyLab/services/strategyRobustnessService");

test("portfolio simulation rejects nonoverlapping histories", async () => {
  const strategies = ["2024", "2025"].map((year, index) => ({ id: String(index), runs: [{ settingsJson: { equity_curve: [{ date: `${year}-01-01`, equity: 100 }, { date: `${year}-01-02`, equity: 110 }] } }] }));
  const service = createPortfolioSimulationService({ prisma: { run: (fn) => fn({ strategyExperiment: { findMany: async () => strategies } }) } });
  await assert.rejects(service.simulateStrategyPortfolio({ userId: "u", body: { experimentIds: ["0", "1"] } }), /common equity dates/);
});

test("RSI perturbations reach executable JSON without changing custom rules", async () => {
  const seen = [];
  await runStrategyRobustness({ experiment: { settingsJson: { rsiThreshold: 55, strategyJson: { executable: { parameters: { rsiThreshold: 55 }, entryRules: [{ custom: true }] } } } }, baseConfig: {}, runBacktest: async (config) => { seen.push(config); return { result: { total_return_pct: 1, sharpe_ratio: 1 } }; } });
  assert.equal(seen[3].strategyConfig.strategyJson.executable.parameters.rsiThreshold, 44);
  assert.equal(seen[4].strategyConfig.strategyJson.executable.parameters.rsiThreshold, 66);
  assert.deepEqual(seen[3].strategyConfig.strategyJson.executable.entryRules, [{ custom: true }]);
});

test("Monte Carlo tracks path ruin and does not label total return as CAGR", () => {
  const service = createMonteCarloService({ prisma: null });
  const run = service.runSimulation([-40, 100], () => 0.999, { slippagePct: 0, partialFillProbability: 0 });
  assert.equal(run.ruined, true);
  const summary = service.summarizeSimulations([{ ...run, returnPct: 21 }]);
  assert.equal(summary.expectedCagr, null);
  assert.equal(summary.expectedReturn, 21);
});
