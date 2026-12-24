const { accessError } = require("./entitlements");

const questions = {
  experience: { label: "How much trading and quantitative research have you done?", options: {
    beginner: "I'm getting started", intermediate: "I've traded or tested strategies", advanced: "I already run quantitative research",
  } },
  objective: { label: "What's your first goal?", options: {
    learn: "Learn systematic trading", signals: "Find and assess trade ideas", research: "Validate strategies", portfolio: "Build and monitor a portfolio",
  } },
  market: { label: "Where do you want to focus?", options: {
    us: "US equities", sg: "Singapore equities", global: "US and Singapore equities", derivatives: "Options and derivatives",
  } },
  method: { label: "How would you like to develop strategies?", options: {
    presets: "Start from a preset", rules: "Build with rules", copilot: "Work with Copilot", code: "Use programmable strategies",
  } },
  depth: { label: "How deep should your research go?", options: {
    standard: "Start with a backtest", robustness: "Check out-of-sample performance", portfolio: "Stress-test and compare allocations",
  } },
  preference: { label: "Which access would you like to explore?", options: {
    free: "Start with Free", pro: "Explore Pro",
  } },
};

function validateAnswers(input) {
  return Object.fromEntries(Object.entries(questions).map(([key, { options }]) => {
    const answer = input?.[key];
    if (typeof answer !== "string" || !Object.hasOwn(options, answer)) {
      throw accessError("INVALID_REQUEST", { field: key }, "Select an answer for each onboarding question.");
    }
    return [key, answer];
  }));
}

function recommend(answers) {
  if (!answers) return null;
  const advanced = answers.depth !== "standard" || answers.objective === "research";
  const equitySymbols = answers.market === "sg" ? ["D05.SI", "O39.SI", "U11.SI"]
    : answers.market === "global" ? ["SPY", "AAPL", "D05.SI"] : ["SPY", "QQQ", "AAPL"];
  const first = {
    learn: ["strategy.studio", "Open Strategy Studio", "/strategy-lab"],
    signals: ["market.scanner", "Open Scanner", "/scanner"],
    research: ["strategy.studio", "Open Strategy Studio", "/strategy-lab"],
    portfolio: ["portfolio.dashboard", "Open Portfolio", "/portfolio"],
  }[answers.objective];
  return {
    recommendedPlan: advanced ? "pro" : "free",
    workflow: first,
    features: [
      first[0],
      answers.method === "copilot" ? "strategy.copilot" : "backtest.standard",
      answers.depth === "robustness" ? "backtest.walk_forward" :
        answers.depth === "portfolio" ? "portfolio.multi_strategy" : "research.monte_carlo",
    ],
    guide: answers.experience === "beginner"
      ? "Start with one symbol, review the historical trades and rehearse a paper order."
      : "Write down your trading hypothesis and compare historical results across distinct market periods.",
    starter: answers.method === "presets" || answers.experience === "beginner"
      ? "Try a trend-following preset, then compare its trade history with a mean-reversion preset."
      : "Start with a simple momentum or mean-reversion rule and record the assumptions you want to test.",
    watchlist: equitySymbols,
    marketNote: answers.market === "derivatives" ? "Derivatives research is on the roadmap. The watchlist contains equity-market proxies." : null,
  };
}

module.exports = { questions, validateAnswers, recommend };
