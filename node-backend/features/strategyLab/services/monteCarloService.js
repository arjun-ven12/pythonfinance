const { accessError } = require("../../subscriptions/entitlements");

function createMonteCarloService({ prisma, entitlements }) {
  function numberOption(value, fallback, name, min, max, integer = false) {
    const parsed = value == null ? fallback : Number(value);
    if (typeof value === "boolean" || value === "" || !Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed))) {
      const error = new Error(`${name} must be ${integer ? "an integer" : "a number"} between ${min} and ${max}.`);
      error.statusCode = 400;
      throw error;
    }
    return parsed;
  }
  function createRandom(seed) {
    let state = seed ?? 42;
    return () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
  }

  function shuffle(values, random) {
    const items = [...values];
    for (let index = items.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(random() * (index + 1));
      [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
    }
    return items;
  }

  function runSimulation(tradeReturns, random, options = {}) {
    const slippage = numberOption(options.slippagePct, 0.15, "slippagePct", 0, 100) / 100;
    const partialFillProbability = numberOption(options.partialFillProbability, 0.1, "partialFillProbability", 0, 1);
    if (!tradeReturns.length || tradeReturns.some((value) => !Number.isFinite(value) || value < -100)) {
      throw new Error("Stress testing requires finite trade returns of at least -100%.");
    }
    let equity = 100;
    let peak = 100;
    let maxDrawdown = 0;
    let ruined = false;

    for (const tradeReturn of shuffle(tradeReturns, random)) {
      const delayPenalty = random() * slippage;
      const fillRatio = random() < partialFillProbability ? 0.5 + random() * 0.4 : 1;
      equity *= 1 + ((tradeReturn / 100) - delayPenalty) * fillRatio;
      equity = Math.max(0, equity);
      ruined ||= equity <= 70;
      peak = Math.max(peak, equity);
      maxDrawdown = Math.min(maxDrawdown, ((equity - peak) / peak) * 100);
    }

    return {
      returnPct: equity - 100,
      maxDrawdown,
      ruined,
      years: Number(options.years) > 0 ? Number(options.years) : null,
      drawdown20: maxDrawdown <= -20,
    };
  }

  function summarizeSimulations(simulations) {
    const sortedReturns = [...simulations].sort((a, b) => a.returnPct - b.returnPct);
    const percentile = (ratio) => {
      if (sortedReturns.length === 0) return null;
      const index = Math.min(sortedReturns.length - 1, Math.max(0, Math.floor((sortedReturns.length - 1) * ratio)));
      return sortedReturns[index].returnPct;
    };
    const averageReturn =
      sortedReturns.reduce((sum, item) => sum + item.returnPct, 0) /
      Math.max(1, sortedReturns.length);

    return {
      worstReturn: percentile(0),
      medianReturn: percentile(0.5),
      bestReturn: percentile(1),
      riskOfRuin:
        (simulations.filter((item) => item.ruined).length / Math.max(1, simulations.length)) * 100,
      probability20Drawdown:
        (simulations.filter((item) => item.drawdown20).length / Math.max(1, simulations.length)) * 100,
      expectedReturn: averageReturn,
      expectedCagr: simulations.length && simulations.every((item) => item.years > 0)
        ? simulations.reduce((sum, item) => sum + ((Math.max(0, 1 + item.returnPct / 100) ** (1 / item.years)) - 1) * 100, 0) / simulations.length
        : null,
      simulations,
    };
  }

  async function runMonteCarloStress({ userId, experimentId, body = {}, basic = false }) {
    const feature = basic ? "research.monte_carlo" : "research.monte_carlo_advanced";
    const access = await entitlements?.assert(userId, feature);
    if (!basic) await entitlements?.assert(userId, "research.stress_testing");
    const maximum = access?.limits.monteCarloPaths ?? 1000;
    if (maximum < 1) throw accessError("USAGE_LIMIT_EXCEEDED", { bucket: "monteCarloPaths", limit: maximum });
    const simulationCount = numberOption(body.simulationCount, Math.min(maximum, basic ? 100 : 500),
      "simulationCount", entitlements ? 1 : 100, entitlements ? 10000 : 1000, true);
    if (simulationCount > maximum) throw accessError("USAGE_LIMIT_EXCEEDED", {
      bucket: "monteCarloPaths", limit: maximum, requested: simulationCount,
    });
    const seed = numberOption(body.seed, 42, "seed", 0, 4294967295, true);
    numberOption(body.slippagePct, 0.15, "slippagePct", 0, 100);
    numberOption(body.partialFillProbability, 0.1, "partialFillProbability", 0, 1);
    const experiment = await prisma.run((db) =>
      db.strategyExperiment.findFirst({
        where: { id: experimentId, userId },
        include: {
          runs: {
            orderBy: { createdAt: "desc" },
            take: 1,
            include: { trades: true },
          },
        },
      })
    );

    if (!experiment) {
      const error = new Error("Strategy experiment not found.");
      error.statusCode = 404;
      throw error;
    }

    const latestRun = experiment.runs?.[0] || null;
    const trades = latestRun?.trades || [];
    const tradeReturns = trades
      .map((trade) => Number(trade.returnPct ?? trade.raw?.return_pct ?? 0))
      .filter(Number.isFinite);

    if (tradeReturns.length === 0) {
      throw new Error("Run at least one backtest with persisted trades before stress testing.");
    }

    await entitlements?.assert(userId, feature);
    const random = createRandom(seed);
    const dates = trades.flatMap((trade) => [trade.entryDate, trade.exitDate]).filter(Boolean).map((date) => new Date(date).getTime()).filter(Number.isFinite);
    const years = dates.length > 1 ? (Math.max(...dates) - Math.min(...dates)) / (365.25 * 86400000) : null;
    const simulations = Array.from({ length: simulationCount }, () =>
      runSimulation(tradeReturns, random, { ...body, years })
    );
    const summary = summarizeSimulations(simulations);
    const persisted = await prisma.run((db) =>
      db.strategyStressResult.create({
        data: {
          userId,
          experimentId,
          simulationCount,
          bestReturn: summary.bestReturn,
          medianReturn: summary.medianReturn,
          worstReturn: summary.worstReturn,
          riskOfRuin: summary.riskOfRuin,
          probability20Drawdown: summary.probability20Drawdown,
          expectedCagr: summary.expectedCagr,
          resultJson: {
            runId: latestRun?.id || null,
            tradeCount: tradeReturns.length,
            assumptions: body,
            sample: simulations.slice(0, 100),
          },
        },
      })
    );

    return { stressResult: persisted, summary };
  }

  return {
    runMonteCarloStress,
    runSimulation,
    summarizeSimulations,
  };
}

module.exports = {
  createMonteCarloService,
};
