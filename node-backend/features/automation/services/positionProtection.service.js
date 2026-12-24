const { executionPrice } = require("../../../services/executionQuote");

function createPositionProtectionService({ prisma, leaseService, getPortfolioForUser, getQuote,
  readUserSetting, readResolvedBrokerConfig, runPaperOrder, persistPaperExecutionResult, getRequestOrderPayload, appendMark,
  marketSessionOpen = async () => true, onFailure = async () => {}, onExecuted = async () => {} }) {
  async function processUser(userId, leaseHeld = false, assertLease = () => {}) {
    if (!leaseHeld) return leaseService.withLease(`position-protection:${userId}`, (check) => processUser(userId, true, check));
    // Broker positions require broker-native protection, not a second simulated exit.
    if ((await readResolvedBrokerConfig(userId)).provider !== "INTERNAL_PAPER") return { skipped: true };
    const settings = await readUserSetting(userId, "execution_settings", {});
    const { ledgerState } = await getPortfolioForUser(userId);
    const outcomes = [];
    for (const position of Object.values(ledgerState.positions || {})) {
      if (!(Number(position.quantity) > 0)) continue;
      try {
        if (!(await marketSessionOpen(position.symbol.endsWith(".SI") ? "SG" : "US"))) continue;
        const price = executionPrice(await getQuote(userId, position.symbol));
        assertLease();
        const trailingStop = Number(position.trailing_distance) > 0
          ? Math.max(Number(position.high_water_price || position.last_price || position.avg_price), price) - Number(position.trailing_distance) : 0;
        const stop = Math.max(Number(position.stop_loss || 0), trailingStop);
        const reason = stop > 0 && price <= stop ? "STOP_LOSS" : Number(position.take_profit) > 0 && price >= Number(position.take_profit) ? "TAKE_PROFIT" : null;
        await appendMark(userId, position.symbol, price);
        if (!reason) continue;
        // Quotes/marks may await I/O while a manual fill changes the position.
        const latest = (await getPortfolioForUser(userId)).ledgerState.positions?.[position.symbol];
        if (!(Number(latest?.quantity) > 0)) continue;
        const key = `${position.symbol}:${position.entry_execution_id || position.avg_price}`;
        if (`${latest.symbol}:${latest.entry_execution_id || latest.avg_price}` !== key) continue;
        let approval = await prisma.run((db) => db.approvalRequest.findFirst({ where: {
          userId, side: "SELL", raw: { path: ["protection_key"], equals: key },
          status: { in: ["PENDING", "APPROVED"] },
        } }));
        if (!approval) {
          approval = await prisma.run((db) => db.approvalRequest.create({ data: {
            userId, symbol: position.symbol, side: "SELL", quantity: Number(latest.quantity),
            entryPrice: price, status: settings.execution_mode === "FULL_AUTOMATION" ? "APPROVED" : "PENDING",
            approvalMode: settings.execution_mode || "MANUAL_APPROVAL", reason,
            raw: { source: "PROTECTIVE_EXIT", protection_key: key, strategyVersionId: position.strategyVersionId || null },
          } }));
        } else if (["PENDING", "APPROVED"].includes(approval.status)) {
          const updates = { quantity: Number(latest.quantity), entryPrice: price, reason };
          // Increasing a human-approved exit needs a fresh human decision.
          if (updates.quantity > Number(approval.quantity) && approval.approvalMode !== "FULL_AUTOMATION") updates.status = "PENDING";
          const changed = await prisma.run((db) => db.approvalRequest.updateMany({
            where: { id: approval.id, userId, status: approval.status, quantity: approval.quantity }, data: updates,
          }));
          if (changed.count !== 1) continue; // Another executor already changed it.
          approval = { ...approval, ...updates };
        }
        if (approval.status === "APPROVED" && settings.execution_mode === "FULL_AUTOMATION") {
          assertLease();
          if (assertLease.verify) await assertLease.verify();
          const result = await runPaperOrder(getRequestOrderPayload(approval), userId);
          assertLease();
          if (result.filled) {
            await persistPaperExecutionResult(userId, approval.id, result, {}, `Automatic protective ${reason} exit.`);
            await onExecuted(userId, approval, result).catch(() => {});
          }
        }
        outcomes.push({ symbol: position.symbol, reason, approvalId: approval.id });
      } catch (error) { await onFailure(userId, error).catch(() => {}); outcomes.push({ symbol: position.symbol, error: error.message }); }
    }
    return outcomes;
  }
  return { processUser };
}
module.exports = { createPositionProtectionService };
