const strategy = new Set(["generateStrategyDraft", "explainStrategy", "reviewStrategy", "answerStrategyQuestion", "playbookRecommendation"]);
const versioning = new Set(["compareStrategiesCopilot", "compareStrategyVersions"]);
const advanced = new Set(["proposeStrategyEdit"]);
const workspace = new Set([
  "strategyResearchReport", "strategyResearchQuestion", "generateStrategyResearchReport", "answerStrategyResearchQuestion",
  "deepResearch", "portfolioImpact", "strategyImpact", "matrixImpact", "comparisonResearch",
  "researchProjectReport", "researchProjectQuestion", "researchThesisReview", "researchChangeAnalysis", "researchProjectComparison",
]);

function aiFeature(operation) {
  if (strategy.has(operation)) return "strategy.copilot";
  if (versioning.has(operation)) return "strategy.versioning";
  if (advanced.has(operation)) return "strategy.advanced";
  if (workspace.has(operation)) return "research.workspace";
  if (operation === "companyResearch") return "research.fundamentals";
  if (operation.startsWith("matrix")) return "portfolio.multi_strategy";
  if (operation.startsWith("portfolio")) return "portfolio.construction";
  return "market.ai";
}

module.exports = { aiFeature };
