const { fail } = require("./executionPolicy");
function createExecutionRunner({ controller: ctl, lifecycle, prisma, readEngineStatus, startScheduler, now = () => Date.now() }) {
  const run = (fn) => prisma.run(fn);
  async function tickUser(userId) {
    let c = await ctl.control(userId); if (!c || c.status === "DISABLED") return;
    try {
      if (c.mode === "PAPER_AUTONOMOUS") {
        if (c.status !== "ACTIVE") return;
        const s = await ctl.reconcile(userId);
        if ((s.dayStartEquity - s.equity) / s.dayStartEquity * 100 >= c.policy.maxDailyLossPct || (s.highWaterEquity - s.equity) / s.highWaterEquity * 100 >= c.policy.maxDrawdownPct) throw fail("Paper loss/drawdown limit breached.", "LOSS_LIMIT");
      } else {
        await lifecycle.tickUser(userId);
        c = await ctl.control(userId);
        if (c.status !== "ACTIVE" || c.mode !== "LIVE_AUTONOMOUS") return;
        const snapshot = c.snapshot;
        if (!snapshot?.reconciled || !snapshot.positionsProtected || now() - new Date(c.lastReconciledAt).getTime() > 30000) return;
        const approvals = await run((db) => db.approvalRequest.findMany({ where: { userId, status: { in: ["PENDING", "APPROVED"] },
          approvalMode: "FULL_AUTOMATION", side: { in: ["BUY", "SELL"] }, createdAt: { gt: new Date(now() - c.policy.maxSignalAgeMs) },
          raw: { path: ["auto_execute_eligible"], equals: true } }, orderBy: { createdAt: "desc" }, take: 20 }));
        for (const approval of approvals) {
          const strategyVersionId = approval.raw?.strategyVersionId || approval.raw?.order?.strategyVersionId;
          if (!c.policy.symbols.includes(approval.symbol) || !c.policy.strategyVersionIds.includes(strategyVersionId) || Number(approval.confidence || 0) < Number(c.policy.minConfidence ?? 85)) continue;
          const key = `signal:${approval.id}`;
          if (await run((db) => db.executionIntent.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey: key } } }))) continue;
          const q = await ctl.quoteFor(userId, c, approval.symbol);
          const price = (approval.side === "SELL" ? Math.floor(Number(q.bid) / Number(q.tickSize)) : Math.ceil(Number(q.ask) / Number(q.tickSize))) * Number(q.tickSize);
          const lot = Number(q.lotSize); const stop = Number(approval.stopLoss);
          const held = snapshot.positions.find((item) => item.symbol === approval.symbol);
          const gross = snapshot.positions.reduce((sum, item) => sum + Math.abs(Number(item.marketValue)), 0);
          const cash = Math.min(snapshot.cash, snapshot.buyingPower, c.policy.maxOrderNotional, c.policy.maxPositionNotional - Number(held?.marketValue || 0), snapshot.equity * c.policy.maxGrossExposurePct / 100 - gross);
          const riskQty = price > stop ? snapshot.equity * c.policy.maxRiskPerTradePct / 100 / (price - stop) : 0;
          // Confirmed stops may reserve the shares. The exit lifecycle must
          // cancel those reservations and revalidate actual sellable quantity.
          const qty = Math.floor((approval.side === "SELL" ? Math.min(Number(approval.quantity), snapshot.positionsProtected ? Number(held?.quantity || 0) : Number(held?.availableQuantity || 0)) : Math.min(Number(approval.quantity), cash / price, riskQty)) / lot) * lot;
          if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price)) continue;
          await ctl.prepare(userId, { idempotencyKey: key, approvalId: approval.id, symbol: approval.symbol, side: approval.side, quantity: qty,
            limitPrice: price, stopPrice: stop, targetPrice: approval.takeProfit, strategyVersionId,
            allocationExplanation: `Capped by signal quantity, available cash, stop risk and position/portfolio limits (${qty} shares).` });
          break;
        }
      }
      if (c.status === "ACTIVE" && c.mode !== "LIVE_SUPERVISED" && !(await readEngineStatus(userId)).is_running) await startScheduler(userId, c.policy);
    } catch (error) { await ctl.suspend(userId, error.message, error.code || "AUTOMATION_FAILED"); }
  }
  return { tickUser };
}
module.exports = { createExecutionRunner };
