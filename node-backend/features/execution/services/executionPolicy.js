const crypto = require("node:crypto");
const MODES = new Set(["PAPER_AUTONOMOUS", "LIVE_SUPERVISED", "LIVE_AUTONOMOUS"]);
function fail(message, code = "RISK_BLOCKED") { const error = new Error(message); error.code = code; error.statusCode = 409; return error; }
function finite(value, name, min = 0, max = Infinity) {
  if (value == null || typeof value === "boolean" || value === "" || !Number.isFinite(Number(value)) || Number(value) < min || Number(value) > max) throw fail(`Invalid ${name}.`, "INVALID_POLICY");
  return Number(value);
}
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
function policyHash(policy) { return crypto.createHash("sha256").update(canonical(policy)).digest("hex"); }
function validatePolicy(input, mode) {
  if (!MODES.has(mode)) throw fail("Unknown execution mode.", "INVALID_POLICY");
  const p = { ...input, version: 1 };
  for (const key of ["symbols", "markets", "strategyVersionIds"]) {
    if (!Array.isArray(p[key]) || !p[key].length || p[key].length > 200 || p[key].some((item) => typeof item !== "string" || !item.trim())) throw fail(`${key} must be a non-empty allowlist.`, "INVALID_POLICY");
    p[key] = [...new Set(p[key].map((item) => key === "strategyVersionIds" ? item.trim() : item.trim().toUpperCase()))];
  }
  if (p.symbols.some((symbol) => !/^[A-Z0-9.-]{1,20}$/.test(symbol)) || p.markets.some((market) => !["US", "SG"].includes(market))) throw fail("Unsupported security or market.", "INVALID_POLICY");
  for (const key of ["maxOrderNotional", "maxPositionNotional", "maxDailyNotional", "maxDailyOrders", "maxOpenPositions"]) p[key] = finite(p[key], key, 1);
  for (const key of ["maxDailyLossPct", "maxDrawdownPct", "maxGrossExposurePct"]) p[key] = finite(p[key], key, 0.01, 100);
  p.maxQuoteAgeMs = finite(p.maxQuoteAgeMs, "maxQuoteAgeMs", 1000, 60000);
  p.maxSpreadBps = finite(p.maxSpreadBps, "maxSpreadBps", 1, 500);
  p.maxSlippageBps = finite(p.maxSlippageBps, "maxSlippageBps", 1, 100);
  p.maxRiskPerTradePct = finite(p.maxRiskPerTradePct ?? 1, "maxRiskPerTradePct", 0.01, 5);
  p.minConfidence = finite(p.minConfidence ?? 85, "minConfidence", 0, 100);
  p.maxSignalAgeMs = finite(p.maxSignalAgeMs ?? 300000, "maxSignalAgeMs", 1000, 900000);
  p.maxEntryAgeMs = finite(p.maxEntryAgeMs ?? 60000, "maxEntryAgeMs", 1000, 300000);
  for (const key of ["maxDailyOrders", "maxOpenPositions"]) if (!Number.isInteger(p[key])) throw fail(`${key} must be an integer.`, "INVALID_POLICY");
  if (p.maxOrderNotional > p.maxPositionNotional || p.maxOrderNotional > p.maxDailyNotional) throw fail("Order limit exceeds position or daily limit.", "INVALID_POLICY");
  p.currency = String(p.currency || "").toUpperCase();
  if (!["USD", "SGD"].includes(p.currency)) throw fail("An explicit account currency is required.", "INVALID_POLICY");
  if (mode !== "PAPER_AUTONOMOUS" && p.markets.some((market) => (market === "US" ? "USD" : "SGD") !== p.currency)) throw fail("Live execution currently requires one settlement currency: US/USD or SG/SGD. Automatic FX is not supported.", "INVALID_POLICY");
  p.accountId = String(p.accountId || (mode === "PAPER_AUTONOMOUS" ? "INTERNAL_PAPER" : ""));
  if (!p.accountId) throw fail("Select an exact account.", "INVALID_POLICY");
  p.protection = p.protection || "BROKER_STOP_MONITORED_TARGET";
  if (mode !== "PAPER_AUTONOMOUS" && (p.protection !== "BROKER_STOP_MONITORED_TARGET" || p.acceptProtectionGap !== true || p.acceptMonitoredTarget !== true || p.acceptMarketExit !== true)) throw fail("Moomoo requires explicit acceptance of fill-to-stop and monitored-target outage limitations.", "PROTECTION_UNAVAILABLE");
  return p;
}
function riskDecision({ policy: p, order, snapshot: s, quote: q, pending = [], dailyOrders = [], now = Date.now(), marketOpen, approvedStrategy, generationValid = true }) {
  if (!generationValid) throw fail("Execution activation changed.", "ACTIVATION_CHANGED");
  if (!marketOpen) throw fail("Exchange is closed.", "MARKET_CLOSED");
  if (!s || s.reconciled !== true || !s.authenticated || s.accountId !== p.accountId || s.currency !== p.currency || s.accountChanged) throw fail("Account state is unverified or mismatched.", "ACCOUNT_UNVERIFIED");
  if (!Number.isFinite(Date.parse(s.timestamp)) || now - Date.parse(s.timestamp) > 30000 || Date.parse(s.timestamp) > now + 1000) throw fail("Account snapshot is stale.", "STALE_ACCOUNT");
  if (!q || !Number.isFinite(Date.parse(q.timestamp)) || now - Date.parse(q.timestamp) > p.maxQuoteAgeMs || Date.parse(q.timestamp) > now + 1000 || q.halted !== false || q.tradable !== true) throw fail("Fresh tradable market data is required.", "STALE_MARKET_DATA");
  const bid = finite(q.bid, "bid", 0.000001); const ask = finite(q.ask, "ask", bid);
  if ((ask - bid) / ((ask + bid) / 2) * 10000 > p.maxSpreadBps) throw fail("Spread exceeds policy.", "SPREAD_LIMIT");
  if (!p.symbols.includes(order.symbol) || !p.markets.includes(order.market) || !s.markets?.includes(order.market)) throw fail("Security/market permission denied.", "ALLOWLIST");
  if ((order.side === "BUY" && !approvedStrategy) || !p.strategyVersionIds.includes(order.strategyVersionId)) throw fail("Strategy is not approved.", "STRATEGY_NOT_APPROVED");
  const qty = finite(order.quantity, "quantity", 0.000001); const lot = finite(q.lotSize, "lotSize", 1);
  const tick = finite(q.tickSize, "tickSize", 0.00000001);
  const price = finite(order.limitPrice, "limitPrice", 0.000001);
  if (Math.abs(qty / lot - Math.round(qty / lot)) > 1e-8 || Math.abs(price / tick - Math.round(price / tick)) > 1e-6) throw fail("Order violates lot size or tick size.", "INSTRUMENT_RULES");
  if (!["BUY", "SELL"].includes(order.side) || order.orderType !== "LIMIT") throw fail("Only long-stock LIMIT entries/exits are permitted.", "ORDER_TYPE");
  if (Math.abs(price / (order.side === "BUY" ? ask : bid) - 1) * 10000 > p.maxSlippageBps) throw fail("Limit price is outside the current quote collar.", "PRICE_COLLAR");
  const positions = s.positions || [];
  const held = positions.find((item) => item.symbol === order.symbol);
  if (positions.some((position) => !Number.isFinite(Number(position.marketValue)) || !Number.isFinite(Number(position.quantity)))) throw fail("Position valuations are incomplete.", "ACCOUNT_UNVERIFIED");
  if (pending.some((item) => item.symbol === order.symbol && ["PREPARED", "SUBMITTING", "UNKNOWN", "SUBMITTED", "PARTIAL"].includes(item.state))) throw fail("An unresolved order already exists for this symbol.", "DUPLICATE_ORDER");
  const notional = qty * price;
  if (order.side === "BUY" && notional > p.maxOrderNotional) throw fail("Order notional exceeds policy.", "ORDER_LIMIT");
  if (order.side === "SELL") {
    if (!held || qty > Number(held.availableQuantity ?? held.quantity)) throw fail("SELL exceeds available long position.", "INSUFFICIENT_POSITION");
    return { allowed: true, notional, reducing: true, checkedAt: new Date(now).toISOString() };
  }
  finite(s.equity, "equity", 0.000001); finite(s.buyingPower, "buyingPower"); finite(s.cash, "cash");
  if (!Number.isFinite(s.dayStartEquity) || !Number.isFinite(s.highWaterEquity) || s.dayStartEquity <= 0 || s.highWaterEquity <= 0) throw fail("Risk baselines unavailable.", "RISK_BASELINE");
  if ((s.dayStartEquity - s.equity) / s.dayStartEquity * 100 >= p.maxDailyLossPct || (s.highWaterEquity - s.equity) / s.highWaterEquity * 100 >= p.maxDrawdownPct) throw fail("Loss/drawdown limit breached.", "LOSS_LIMIT");
  const reserved = pending.filter((item) => item.side === "BUY").reduce((sum, item) => sum + Number(item.reservedNotional || 0), 0);
  if (notional + reserved > Math.min(s.cash, s.buyingPower)) throw fail("Insufficient unreserved cash/buying power.", "BUYING_POWER");
  if (dailyOrders.length >= p.maxDailyOrders || dailyOrders.reduce((sum, item) => sum + Number(item.reservedNotional || 0), 0) + notional > p.maxDailyNotional) throw fail("Daily order budget exhausted.", "DAILY_LIMIT");
  const positionValue = Number(held?.marketValue || 0);
  if (positionValue + notional > p.maxPositionNotional) throw fail("Position concentration exceeds policy.", "POSITION_LIMIT");
  const gross = positions.reduce((sum, item) => sum + Math.abs(Number(item.marketValue)), 0);
  if ((gross + reserved + notional) / s.equity * 100 > p.maxGrossExposurePct) throw fail("Portfolio exposure exceeds policy.", "EXPOSURE_LIMIT");
  if (!held && positions.filter((item) => Number(item.quantity) !== 0).length + new Set(pending.filter((item) => item.side === "BUY").map((item) => item.symbol)).size >= p.maxOpenPositions) throw fail("Maximum positions reached.", "POSITION_COUNT");
  if (!(Number(order.stopPrice) > 0 && order.stopPrice < price) || (order.targetPrice != null && !(order.targetPrice > price))) throw fail("Entry protection levels are invalid.", "PROTECTION_UNAVAILABLE");
  if (Number(order.stopPrice) >= bid || Math.abs(Number(order.stopPrice) / tick - Math.round(Number(order.stopPrice) / tick)) > 1e-6) throw fail("Stop trigger violates the instrument tick or current bid.", "INSTRUMENT_RULES");
  if (qty * (price - Number(order.stopPrice)) > s.equity * p.maxRiskPerTradePct / 100) throw fail("Per-trade stop risk exceeds policy.", "STOP_RISK_LIMIT");
  if (s.positionsProtected === false) throw fail("An existing position lacks confirmed protection.", "PROTECTION_UNAVAILABLE");
  if (!s.protectionVerified) throw fail("Required broker protection has not passed account acceptance.", "PROTECTION_UNAVAILABLE");
  return { allowed: true, notional, reducing: false, checkedAt: new Date(now).toISOString() };
}
module.exports = { MODES, fail, finite, canonical, policyHash, validatePolicy, riskDecision };
