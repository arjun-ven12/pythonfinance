const express = require("express");
function createExecutionRouter({ controller, lifecycle, prisma }) {
  const router = express.Router();
  const handle = (work) => async (req, res) => { try { res.json(await work(req)); } catch (error) { res.status(error.statusCode || 500).json({ error: error.message, code: error.code || "EXECUTION_ERROR" }); } };
  const operator = (req, res, next) => req.user?.role === "LEVEL_3_OWNER_ADMIN" ? next() : res.status(403).json({ error: "Execution changes require the owner/operator role." });
  router.get("/status", handle((req) => controller.status(req.user.id)));
  router.get("/strategies", handle((req) => prisma.run((db) => db.strategyVersion.findMany({ where: { userId: req.user.id, deploymentStatus: "ACTIVE" }, select: { id: true, version: true, experiment: { select: { name: true } } }, take: 200 }))));
  router.post("/configure", operator, handle((req) => controller.configure(req.user.id, req.body)));
  router.post("/activate", operator, handle((req) => controller.activate(req.user.id, req.body.authorization)));
  router.post("/reconcile", operator, handle((req) => controller.reconcile(req.user.id)));
  router.post("/acknowledge-cash", operator, handle(async (req) => {
    const c = await controller.control(req.user.id);
    if (!c || req.body.confirmation !== `ACKNOWLEDGE CASH ${c.accountId}`) { const error = new Error("Explicit account cash-adjustment acknowledgement is required."); error.statusCode = 409; throw error; }
    return controller.reconcile(req.user.id, { acknowledgeCash: true });
  }));
  router.post("/stop", operator, handle(async (req) => { const result = await controller.stop(req.user.id); void lifecycle.tickUser(req.user.id).catch(() => {}); return result; }));
  router.post("/intents", operator, handle(async (req) => {
    const approval = await prisma.run((db) => db.approvalRequest.findFirst({ where: { id: String(req.body.approvalId || ""), userId: req.user.id, status: "APPROVED" } }));
    if (!approval) { const error = new Error("Select an owned, approved proposal."); error.statusCode = 409; throw error; }
    return controller.prepare(req.user.id, { idempotencyKey: `approval:${approval.id}`, approvalId: approval.id, symbol: approval.symbol, side: approval.side,
      quantity: Number(approval.quantity), limitPrice: Number(approval.entryPrice), stopPrice: approval.stopLoss, targetPrice: approval.takeProfit,
      strategyVersionId: approval.raw?.strategyVersionId || approval.raw?.order?.strategyVersionId });
  }));
  router.post("/intents/:id/authorize", operator, handle((req) => {
    if (req.body.confirmation !== `EXECUTE LIVE ${req.params.id}`) { const error = new Error("Explicit live-order confirmation is required."); error.statusCode = 400; throw error; }
    return controller.dispatch(req.user.id, req.params.id, { authorizedByHuman: true });
  }));
  router.post("/intents/:id/cancel", operator, handle(async (req) => {
    const result = await prisma.run((db) => db.executionIntent.updateMany({ where: { id: req.params.id, userId: req.user.id, state: "PREPARED" }, data: { state: "CANCELLED" } }));
    if (!result.count) { const error = new Error("Only an unsubmitted owned decision can be discarded here. Stop execution to cancel pending broker entries."); error.statusCode = 409; throw error; }
    return controller.status(req.user.id);
  }));
  router.post("/positions/:parentId/retry-protection", operator, handle(async (req) => {
    const parent = await prisma.run((db) => db.executionIntent.findFirst({ where: { id: req.params.parentId, userId: req.user.id, purpose: "ENTRY", filledQuantity: { gt: 0 } } }));
    if (!parent || req.body.confirmation !== `REPAIR STOP ${parent.symbol}`) { const error = new Error("Explicit native-stop repair confirmation is required."); error.statusCode = 409; throw error; }
    await prisma.run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { request: { ...parent.request, protectionRetryRequested: true } } }));
    await lifecycle.tickUser(req.user.id); return controller.status(req.user.id);
  }));
  router.post("/positions/:parentId/close", operator, handle(async (req) => {
    const parent = await prisma.run((db) => db.executionIntent.findFirst({ where: { id: req.params.parentId, userId: req.user.id, purpose: "ENTRY", filledQuantity: { gt: 0 } } }));
    const quantity = req.body.quantity == null ? null : Number(req.body.quantity);
    if (!parent || (quantity != null && (!Number.isFinite(quantity) || quantity <= 0 || quantity > parent.filledQuantity)) || req.body.confirmation !== (quantity == null ? `CLOSE LIVE ${parent?.symbol}` : `REDUCE LIVE ${parent?.symbol} ${quantity}`)) { const error = new Error("Confirm the exact live position and reduction quantity."); error.statusCode = 409; throw error; }
    await controller.queueExit(req.user.id, parent.id, { quantity });
    await lifecycle.tickUser(req.user.id); return controller.status(req.user.id);
  }));
  return router;
}
module.exports = { createExecutionRouter };
