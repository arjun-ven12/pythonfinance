const express = require("express");

// Express performs path matching for both these guards and the handlers,
// including HEAD, case-insensitive paths and optional trailing slashes.
function createApiPolicy(entitlements) {
  const router = express.Router();
  const gate = (method, paths, feature) => router[method](paths, entitlements.middleware(feature));
  gate("all", ["/market-data{/*rest}", "/chart-data/:symbol"], "market.data");
  gate("all", ["/watchlist", "/watchlist/:symbol", "/stock-universes{/*rest}"], "market.explorer");
  gate("all", ["/run-scan", "/scan-results", "/scans{/*rest}", "/signal-changes", "/opportunity-history/:symbol"], "market.scanner");
  gate("all", ["/alerts{/*rest}", "/alert-rules{/*rest}", "/notification-channels{/*rest}", "/alert-deliveries/process", "/mobile/deliveries"], "trading.monitoring");
  gate("all", ["/paper-orders", "/pre-trade-analysis", "/approval-requests{/*rest}", "/proposed-trades{/*rest}", "/proposed-orders{/*rest}", "/trades"], "trading.paper");
  gate("all", ["/trading/session", "/paper-portfolio", "/paper-trades", "/portfolio-reconciliation", "/portfolio/recompute", "/paper-ledger/integrity"], "portfolio.dashboard");
  gate("all", "/risk-dashboard", "portfolio.risk");
  gate("all", "/portfolio-construction", "portfolio.construction");
  gate("post", "/portfolio/copilot{/*rest}", "portfolio.construction");
  gate("post", ["/portfolio/copilot/scenario", "/portfolio/copilot/compare", "/portfolio/copilot/proposal"], "research.stress_testing");
  gate("all", ["/broker{/*rest}", "/ibkr{/*rest}", "/approval-requests/:id/execute-broker-paper", "/approval-requests/:id/execute-ibkr-paper"], "integrations.broker");
  gate("all", ["/execution/intents/:id/authorize", "/execution/intents", "/execution/acknowledge-cash", "/execution/positions/:id/close",
    "/execution/positions/:id/retry-protection"], "trading.live");
  gate("post", ["/start-engine", "/execution/configure", "/execution/activate"], "trading.automation");
  router.post(["/execution-settings", "/run-scan", "/scans/start"], async (req, _res, next) => {
    const input = req.body?.executionSettings || req.body?.execution_settings || req.body || {};
    const mode = String(input.execution_mode ?? input.executionMode ?? "").trim().toUpperCase();
    const brokerMode = String(input.broker_execution_mode ?? input.brokerExecutionMode ?? "").trim().toUpperCase();
    const live = input.live_trading_enabled ?? input.liveTradingEnabled;
    if (["true", "1", "yes", "on"].includes(String(live).toLowerCase()) ||
      ["LIVE_SUPERVISED", "LIVE_AUTONOMOUS", "LIVE_DRY_RUN"].includes(brokerMode)) {
      await entitlements.assert(req.user.id, "trading.live");
    }
    if (mode === "FULL_AUTOMATION") await entitlements.assert(req.user.id, "trading.automation");
    next();
  });
  gate("all", ["/validation{/*rest}", "/strategy-experiments/:id/regime-analysis"], "research.regime");
  gate("all", ["/playbook{/*rest}", "/playbooks{/*rest}", "/playbook-recommendations{/*rest}"], "strategy.library");
  gate("post", ["/playbooks/:id/versions{/*rest}", "/playbooks/:id/evidence/rebuild"], "strategy.versioning");
  gate("get", ["/strategy-experiments", "/strategy-experiments/:id/memory"], "strategy.library");
  gate("all", ["/strategy-experiments{/*rest}", "/active-strategy"], "strategy.studio");
  gate("post", [
    "/strategy-experiments/generate-draft", "/strategy-experiments/explain",
    "/strategy-experiments/review", "/strategy-experiments/question",
  ], "strategy.copilot");
  gate("all", ["/strategy-lifecycle", "/strategy-leaderboard", "/strategy-experiments/propose-edit", "/strategy-experiments/approve-edit"], "strategy.advanced");
  gate("post", "/strategy-experiments/:id/monte-carlo", "research.monte_carlo");
  gate("post", "/strategy-experiments/:id/stress-test", "research.monte_carlo_advanced");
  gate("all", ["/strategy-compare{/*rest}", "/strategy-experiments/version-compare"], "strategy.versioning");
  gate("all", ["/strategy-active-set{/*rest}", "/strategy-deployment-allocation", "/strategy-portfolio-simulation", "/strategy-matrix-replay", "/strategy-matrix{/*rest}"], "portfolio.multi_strategy");
  gate("post", "/strategy-lab/matrix-copilot{/*rest}", "portfolio.multi_strategy");
  gate("all", ["/strategy-experiments/research-report", "/strategy-experiments/research-question"], "research.workspace");
  for (const method of ["post", "patch", "delete"]) gate(method, "/research/projects{/*rest}", "research.workspace");
  gate("post", "/research/copilot{/*rest}", "market.ai");
  gate("post", ["/research/copilot/deep", "/research/copilot/compare", "/research/copilot/impact/strategy", "/research/copilot/impact/matrix", "/research/copilot/impact/portfolio"], "research.workspace");
  gate("post", ["/research/copilot/company"], "research.fundamentals");
  gate("post", "/ai{/*rest}", "market.ai");

  const owned = (paths, model) => router.all(paths, entitlements.owned(model));
  owned(["/strategy-experiments/:id/run", "/strategy-experiments/:id/robustness", "/strategy-experiments/:id/parameter-sweep",
    "/strategy-experiments/:id/walk-forward", "/strategy-experiments/:id/stress-test", "/strategy-experiments/:id/monte-carlo", "/strategy-experiments/:id/regime-analysis",
    "/strategy-experiments/:id/memory"], "strategyExperiment");
  router.patch("/strategy-experiments/:id", entitlements.owned("strategyExperiment"));
  router.delete("/strategy-experiments/:id", entitlements.owned("strategyExperiment"));
  owned("/research/projects/:id{/*rest}", "researchProject");
  owned("/approval-requests/:id{/*rest}", "approvalRequest");
  owned("/playbooks/:id{/*rest}", "playbook");
  owned("/portfolio/copilot/proposals/:id{/*rest}", "portfolioProposal");
  owned("/strategy-lab/matrix-copilot/proposals/:id{/*rest}", "matrixProposal");
  return router;
}

function guardRouter(router, ...middleware) {
  const guarded = express.Router();
  for (const { route } of router.stack) {
    if (!route) continue;
    for (const method of Object.keys(route.methods)) guarded[method](route.path, ...middleware);
  }
  guarded.use(router);
  return guarded;
}

module.exports = { createApiPolicy, guardRouter };
