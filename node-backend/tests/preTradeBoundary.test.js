const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const childProcess = require("node:child_process");
const createPreTradeService = require("../features/preTrade/services/preTrade.service");
const engineDir = path.resolve(__dirname, "../../python-engine");
const python = process.env.PYTHON_ENGINE_PYTHON || path.join(engineDir, ".venv/bin/python");

test("Node's actual pre-trade context and arguments execute through the Python CLI", { skip: !fs.existsSync(python) }, async () => {
  const script = [
    "import sys, runpy",
    "from unittest.mock import patch",
    "import macro_regime, news_filter, openai_news_reasoner",
    "sys.argv = sys.argv[1:]",
    "with patch.object(macro_regime, 'detect_macro_regime', return_value={'regime':'BULL_MARKET','allow_new_buys':True,'risk_multiplier':1}), patch.object(news_filter, 'evaluate_news_filter', return_value={'allow_trade':True,'events':[]}), patch.object(openai_news_reasoner, 'reason_about_news', return_value={'allow_trade':True,'risk_level':'LOW'}):",
    "    runpy.run_path(sys.argv[0], run_name='__main__')",
  ].join("\n");
  const service = createPreTradeService({
    appendOutput: (current, chunk) => current + chunk,
    getDefaultExecutionSettings: () => ({}),
    getPortfolioForUser: async () => ({ ledgerState: { cash: 100000, equity: 100000, positions: {} } }),
    getProcessFailureMessage: (_message, stderr) => stderr,
    getPythonPath: () => python,
    getTradingHorizon: (value) => value || "SWING",
    parseJsonOutput: JSON.parse,
    preTradeAnalyzerPath: path.join(engineDir, "pre_trade_analyzer.py"),
    pythonEngineDir: engineDir,
    readActiveStrategyConfig: async () => null,
    readScanResultsWithHistory: async () => ({ opportunities: [{ symbol: "AAPL", signal: "BUY", confidence: 95, close: 100, sector: "Technology" }] }),
    readUserSafetyStatus: async () => ({}),
    readUserSetting: async (_userId, _key, fallback) => fallback,
    requireUserId: (value) => value,
    validateSymbol: (value) => value,
    spawn: (command, args, options) => childProcess.spawn(command, ["-c", script, ...args], { ...options, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } }),
  });
  const result = await service.runPreTradeAnalysis("contract-test", { symbol: "AAPL", side: "BUY", quantity: 1, entryPrice: 100, stopLoss: 95, takeProfit: 110 });
  assert.equal(result.allow_trade, true);
  assert.equal(result.recommendation, "EXECUTE");
});
