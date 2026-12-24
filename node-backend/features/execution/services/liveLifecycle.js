const { verifyAuthorization, issuePermit } = require("./liveAuthorization");
const { fail } = require("./executionPolicy");
const { orderState, brokerId } = require("./executionController");
const { dispatchDeadline, assertDispatchWindow } = require("./dispatchWindow");
const { trackedRemaining } = require("./brokerSnapshot");
function createLiveLifecycle({ controller: ctl, prisma, leaseService, marketSessionOpen, env = process.env, now = () => Date.now() }) {
  const run = (fn) => prisma.run(fn);
  async function protectAuthority(userId, c, check) {
    check(); if (check.verify) await check.verify();
    const latest = await ctl.control(userId);
    if (!latest || latest.accountId !== c.accountId || latest.generation !== c.generation || latest.mode !== c.mode) throw fail("Protection authority changed.");
    verifyAuthorization(latest.authorization, { userId, mode: latest.mode, policy: latest.policy, env, now: now() });
  }
  async function mutate(userId, c, intent, action, changes, check, deadline = null) {
    await protectAuthority(userId, c, check);
    const { adapter, input } = await ctl.brokerContext(userId, c);
    await ctl.reserveMutation(userId, c.accountId, intent.id);
    const pendingState = action === "cancel_order" ? "CANCEL_PENDING" : action === "modify_order" ? "MODIFYING" : "SUBMITTING";
    const order = { ...intent, ...changes, clientOrderId: intent.id, brokerOrderId: intent.request.brokerOrderId, timeInForce: intent.purpose === "STOP" ? "GTC" : "DAY" };
    const common = await run((db) => db.$transaction(async tx => {
      const record = await tx.brokerOrder.upsert({ where: { userId_clientOrderId: { userId, clientOrderId: intent.id } },
        create: { userId, clientOrderId: intent.id, broker: "MOOMOO", mode: c.mode, symbol: intent.symbol, side: intent.side, orderType: order.orderType,
          quantity: order.quantity, remainingQuantity: Math.max(0, order.quantity - intent.filledQuantity), status: pendingState,
          lastUpdatedAt: new Date(now()), metadata: { accountId: c.accountId, executionIntentId: intent.id } },
        update: { status: pendingState, lastUpdatedAt: new Date(now()) },
      });
      const claimed = await tx.executionIntent.updateMany({ where: { id: intent.id, state: intent.state }, data: { orderId: record.id, state: pendingState,
        request: { ...intent.request, ...changes, ...(action === "cancel_order" ? { cancelRequested: true } : {}) } } });
      if (claimed.count !== 1) throw fail("Broker mutation was already claimed.", "DUPLICATE_ORDER");
      return record;
    }));
    let dispatchStarted = false;
    try {
      await protectAuthority(userId, c, check);
      if (intent.purpose === "EXIT" && action === "place_order") {
        if (!(await marketSessionOpen(intent.request.market))) throw fail("Exchange is closed.", "MARKET_CLOSED");
        await protectAuthority(userId, c, check);
        assertDispatchWindow(deadline, now());
        order.dispatchDeadlineMs = deadline;
      }
      dispatchStarted = true;
      const result = await adapter.dispatchLive(userId, action, order, input, issuePermit({ accountId: c.accountId, action, intentId: intent.id }));
      let state = orderState(result.order);
      if (action === "cancel_order" && state !== "CANCELLED" && state !== "FILLED") state = "CANCEL_PENDING";
      await run((db) => db.brokerOrder.update({ where: { id: common.id }, data: { status: state, brokerOrderId: brokerId(result.order) || common.brokerOrderId, lastUpdatedAt: new Date(now()) } }));
      await run((db) => db.executionIntent.update({ where: { id: intent.id }, data: { orderId: common.id, state,
        quantity: order.quantity, request: { ...intent.request, ...changes, ...(action === "cancel_order" ? { cancelRequested: true } : {}), brokerOrderId: brokerId(result.order) || intent.request.brokerOrderId } } }));
      await ctl.event(userId, "PROTECTION_MUTATION", `${intent.purpose} ${action}: ${state}`, "INFO", null, intent.id);
      if (["UNKNOWN", "REJECTED"].includes(state)) throw fail("Protective mutation was not acknowledged.");
      return state;
    } catch (error) {
      if (error.definitelyUnsent === true) dispatchStarted = false;
      error.uncertainSubmission = dispatchStarted;
      await run(db => db.$transaction(async tx => {
        await tx.executionIntent.update({ where: { id: intent.id }, data: dispatchStarted ? { state: "UNKNOWN" } : { state: intent.state, request: intent.request } });
        await tx.brokerOrder.update({ where: { id: common.id }, data: { status: dispatchStarted ? "UNKNOWN" : intent.state } });
      }));
      if (!dispatchStarted) throw error;
      await ctl.suspend(userId, "Protective order outcome is uncertain; broker reconciliation is required.", "PROTECTION_FAILURE");
      throw error;
    }
  }
  async function createChild(userId, c, parent, purpose, quantity, request) {
    const seq = await run((db) => db.executionIntent.count({ where: { userId, parentIntentId: parent.id, purpose } }));
    return run((db) => db.executionIntent.create({ data: { userId, idempotencyKey: `${parent.id}:${purpose}:${seq}`, mode: c.mode, accountId: c.accountId,
      symbol: parent.symbol, side: "SELL", quantity, orderType: purpose === "STOP" ? "STOP" : "MARKET", strategyVersionId: parent.strategyVersionId,
      stopPrice: parent.stopPrice, parentIntentId: parent.id, purpose, approvalId: request.approvalId || null, request: { market: parent.request.market, ...request } } }));
  }
  async function submitExit(userId, c, parent, exit, check) {
    let snapshot;
    try {
      // This validation is shared by new and crash-recovered PREPARED exits.
      snapshot = await ctl.reconcile(userId, { protectionOnly: true });
      const position = snapshot.positions.find(p => p.symbol === exit.symbol);
      const currentParent = await run(db => db.executionIntent.findUnique({ where: { id: parent.id } }));
      const currentChildren = await run(db => db.executionIntent.findMany({ where: { userId, parentIntentId: parent.id } }));
      const quote = await ctl.quoteFor(userId, c, exit.symbol);
      const deadline = dispatchDeadline(snapshot, quote, c.policy, now());
      if (snapshot.accountChanged || !(await marketSessionOpen(exit.request.market))) throw fail("Exit account/session is not ready.", "EXIT_NOT_READY");
      const age = now() - Date.parse(quote.timestamp);
      if (!Number.isFinite(age) || age < -1000 || age > c.policy.maxQuoteAgeMs || quote.tradable !== true || quote.halted !== false || !(Number(quote.bid) > 0) || !(Number(quote.ask) >= Number(quote.bid))) throw fail("Exit requires fresh tradable quotes.", "STALE_MARKET_DATA");
      const lot = Number(quote.lotSize);
      if (!position || !currentParent || exit.quantity > trackedRemaining(currentParent, currentChildren) || !Number.isFinite(Number(position.availableQuantity)) || exit.quantity > Number(position.availableQuantity) || exit.quantity > Number(position.quantity) || !(lot >= 1) || !Number.isFinite(lot) || Math.abs(exit.quantity / lot - Math.round(exit.quantity / lot)) > 1e-8) throw fail("Exit sellable quantity/lot is unverified.", "EXIT_QUANTITY_UNAVAILABLE");
      if (!c.policy.symbols.includes(exit.symbol) || !c.policy.markets.includes(exit.request.market) || !snapshot.markets.includes(exit.request.market) || !snapshot.sdkOrderTypes.includes("MARKET")) throw fail("Exit market/order permission is unverified.");
      const working = snapshot.orders.filter(o => String(o.code || "").replace(/^[A-Z]+\./, "") === exit.symbol.replace(/\.SI$/, "") && !["FILLED", "CANCELLED", "REJECTED", "EXPIRED"].includes(orderState(o)));
      const reservedSells = working.filter(o => String(o.trd_side || "").endsWith("SELL")).reduce((sum, o) => sum + Number(o.qty) - Number(o.dealt_qty || 0), 0);
      if (working.some(o => String(o.remark || o.clientOrderId) === parent.id) || reservedSells + exit.quantity > Number(position.quantity)) throw fail("Entry/protective cancellation must be confirmed before exit.", "EXIT_NOT_READY");
      await mutate(userId, c, exit, "place_order", {}, check, deadline);
      return true;
    } catch (error) {
      if (error.uncertainSubmission) throw error;
      // Validation failed before any dispatch: cancellation is certain. Unknown
      // network submissions never enter this branch or get automatically retried.
      await run(db => db.executionIntent.updateMany({ where: { id: exit.id, state: "PREPARED" }, data: { state: "CANCELLED", request: { ...exit.request, validationError: error.code || "EXIT_NOT_READY" } } }));
      // Blocking work may also have aged the holdings used to restore protection.
      try { snapshot = await ctl.reconcile(userId, { protectionOnly: true }); }
      catch { snapshot = null; }
      const currentParent = await run(db => db.executionIntent.findUnique({ where: { id: parent.id } }));
      const currentChildren = await run(db => db.executionIntent.findMany({ where: { userId, parentIntentId: parent.id } }));
      const quantity = snapshot && currentParent ? trackedRemaining(currentParent, currentChildren) : 0;
      if (quantity > 0 && snapshot.sdkOrderTypes.includes("STOP")) {
        const workingSells = snapshot.orders.filter(o => String(o.code || "").replace(/^[A-Z]+\./, "") === parent.symbol.replace(/\.SI$/, "") && String(o.trd_side || "").endsWith("SELL") && ["SUBMITTED", "PARTIAL"].includes(orderState(o)));
        // Never add another sell while an existing exit may fill. Preserve a
        // confirmed stop, or reuse its prepared intent, rather than duplicating it.
        const otherSells = workingSells.filter(o => !currentChildren.some(child => child.id === String(o.remark || o.clientOrderId || "")));
        if (workingSells.length === otherSells.length && otherSells.reduce((sum, o) => sum + Number(o.qty) - Number(o.dealt_qty || 0), 0) + quantity <= Number(snapshot.positions.find(p => p.symbol === parent.symbol)?.quantity || 0)) {
          const existing = await run(db => db.executionIntent.findFirst({ where: { userId, parentIntentId: parent.id, purpose: "STOP", state: { in: ["PREPARED", "SUBMITTED", "PARTIAL", "SUBMITTING", "UNKNOWN", "CANCEL_PENDING", "MODIFYING"] } } }));
          if (!existing || existing.state === "PREPARED") {
            const stop = existing || await createChild(userId, c, parent, "STOP", quantity, {});
            await mutate(userId, c, stop, "place_order", { quantity }, check);
          }
        }
        await run(db => db.executionIntent.update({ where: { id: parent.id }, data: { protectionState: "STOP_PENDING" } }));
      }
      await ctl.suspend(userId, `Exit validation failed: ${error.message}`, error.code || "EXIT_NOT_READY");
      return false;
    }
  }
  async function maintain(userId, c, snapshot, check) {
    const parents = await run((db) => db.executionIntent.findMany({ where: { userId, purpose: "ENTRY", filledQuantity: { gt: 0 }, protectionState: { not: "CLOSED" } }, orderBy: { createdAt: "asc" } }));
    let blocked = false;
    for (const parent of parents) {
      const position = snapshot.positions.find((item) => item.symbol === parent.symbol);
      const children = await run((db) => db.executionIntent.findMany({ where: { userId, parentIntentId: parent.id }, orderBy: { createdAt: "desc" } }));
      const remaining = trackedRemaining(parent, children);
      if (!remaining) {
        // A protective fill does not cancel the unfilled entry remainder.
        // Reconcile again after cancellation before declaring the lifecycle flat.
        if (["SUBMITTED", "PARTIAL"].includes(parent.state)) {
          await mutate(userId, c, parent, "cancel_order", {}, check);
          blocked = true; continue;
        }
        if (["SUBMITTING", "UNKNOWN", "CANCEL_PENDING", "MODIFYING"].includes(parent.state)) { blocked = true; continue; }
        let pending = false;
        for (const child of children.filter((item) => ["SUBMITTED", "PARTIAL"].includes(item.state))) await mutate(userId, c, child, "cancel_order", {}, check);
        for (const child of children) {
          if (child.state === "PREPARED") await run(db => db.$transaction(async tx => {
            const cancelled = await tx.executionIntent.updateMany({ where: { id: child.id, state: "PREPARED" }, data: { state: "CANCELLED" } });
            if (cancelled.count && child.orderId) await tx.brokerOrder.updateMany({ where: { id: child.orderId, userId }, data: { status: "CANCELLED", remainingQuantity: 0 } });
          }));
          else if (["SUBMITTED", "PARTIAL", "SUBMITTING", "UNKNOWN", "CANCEL_PENDING", "MODIFYING"].includes(child.state)) pending = true;
        }
        if (pending) { blocked = true; continue; }
        await run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { protectionState: "CLOSED" } }));
        continue;
      }
      if (remaining > Number(position?.quantity || 0)) throw fail("Tracked position exceeds broker holdings.", "RECONCILIATION_MISMATCH");
      if (["SUBMITTED", "PARTIAL"].includes(parent.state) && children.some(child => child.purpose === "STOP" && child.filledQuantity > 0)) {
        await mutate(userId, c, parent, "cancel_order", {}, check);
        blocked = true; continue;
      }
      const unknown = children.find((item) => ["SUBMITTING", "UNKNOWN", "CANCEL_PENDING", "MODIFYING"].includes(item.state));
      if (unknown) { blocked = true; continue; }
      const failedExit = children.find((item) => item.purpose === "EXIT" && ["CANCELLED", "REJECTED", "EXPIRED"].includes(item.state));
      if (failedExit && parent.request.lastFailedExitId !== failedExit.id) {
        parent.request = { ...parent.request, targetSuspended: true, lastFailedExitId: failedExit.id, manualExitRequested: false, strategyExitRequested: false };
        parent.protectionState = "RESTORE_STOP";
        await run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { request: parent.request, protectionState: "RESTORE_STOP" } }));
        await ctl.event(userId, "EXIT_FAILED", "Target exit did not fully close the position; restoring its native stop and suspending target retries.", "CRITICAL", null, parent.id);
      }
      const exit = children.find((item) => item.purpose === "EXIT" && ["PREPARED", "SUBMITTED", "PARTIAL"].includes(item.state));
      if (exit) {
        blocked = true;
        if (exit.state === "PREPARED") await submitExit(userId, c, parent, exit, check);
        else if (now() - new Date(exit.createdAt).getTime() > 15000) await mutate(userId, c, exit, "cancel_order", {}, check);
        continue;
      }
      const completedExit = children.find((item) => item.purpose === "EXIT" && item.state === "FILLED");
      if (completedExit && parent.request.lastCompletedExitId !== completedExit.id) {
        parent.request = { ...parent.request, lastCompletedExitId: completedExit.id, manualExitRequested: false, strategyExitRequested: false, exitQuantity: null, exitApprovalId: null, exitDecisionId: null };
        parent.protectionState = "RESTORE_STOP";
        await run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { request: parent.request, protectionState: "RESTORE_STOP" } }));
      }
      let stop = children.find((item) => item.purpose === "STOP" && ["PREPARED", "SUBMITTED", "PARTIAL"].includes(item.state));
      const rejectedStop = children.find((item) => item.purpose === "STOP" && item.state === "REJECTED");
      if (!stop && rejectedStop && parent.request.lastRepairedStopId !== rejectedStop.id && !parent.request.protectionRetryRequested) throw fail("Native stop was rejected; explicit operator repair is required.", "PROTECTION_FAILURE");
      // Protection uses the approved stop, and must not depend on the quote feed
      // being available after the entry has filled.
      if (!stop && parent.protectionState !== "TARGET_CANCEL_PENDING") {
        if (!snapshot.sdkOrderTypes.includes("STOP")) throw fail("Broker STOP support cannot be verified.");
        stop = await createChild(userId, c, parent, "STOP", remaining, {});
        await mutate(userId, c, stop, "place_order", {}, check);
        await run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { protectionState: "STOP_PENDING", request: { ...parent.request, protectionRetryRequested: false, lastRepairedStopId: rejectedStop?.id || null } } }));
        blocked = true; continue;
      }
      if (stop?.state === "PREPARED") { await mutate(userId, c, stop, "place_order", {}, check); blocked = true; continue; }
      if (stop) {
        if (!snapshot.orders.some((order) => String(order.remark || order.clientOrderId || "") === stop.id && ["SUBMITTED", "PARTIAL"].includes(orderState(order)))) throw fail("Existing native stop is absent from broker reconciliation.", "PROTECTION_UNVERIFIED");
        const stopTotal = stop.filledQuantity + remaining;
        if (stop.quantity !== stopTotal) {
          await run(db => db.executionIntent.update({ where: { id: parent.id }, data: { protectionState: "STOP_PENDING" } }));
          await mutate(userId, c, stop, "modify_order", { quantity: stopTotal, stopPrice: parent.stopPrice }, check);
          blocked = true; continue;
        }
      }
      let q; let sessionOpen;
      try { q = await ctl.quoteFor(userId, c, parent.symbol); sessionOpen = await marketSessionOpen(parent.request.market); }
      catch (error) {
        if (!stop && parent.protectionState === "TARGET_CANCEL_PENDING") {
          stop = await createChild(userId, c, parent, "STOP", remaining, {});
          await mutate(userId, c, stop, "place_order", {}, check);
          await run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { protectionState: "STOP_PENDING" } }));
        }
        throw error;
      }
      const fresh = !snapshot.accountChanged && q.tradable === true && q.halted === false && Number.isFinite(Date.parse(q.timestamp)) && Date.parse(q.timestamp) <= now() + 1000 && now() - Date.parse(q.timestamp) <= c.policy.maxQuoteAgeMs;
      const targetHit = !parent.request.targetSuspended && (parent.request.manualExitRequested || parent.request.strategyExitRequested || (parent.targetPrice && Number(q.bid) >= parent.targetPrice)) && fresh && sessionOpen;
      if (parent.protectionState === "TARGET_CANCEL_PENDING" && !stop) {
        if (!fresh || !sessionOpen) {
          // A cancelled target transition cannot leave a position without its stop.
          stop = await createChild(userId, c, parent, "STOP", remaining, {});
          await mutate(userId, c, stop, "place_order", {}, check);
          await run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { protectionState: "STOP_PENDING" } }));
          blocked = true; continue;
        }
        const pendingEntry = ["SUBMITTED", "PARTIAL"].includes(parent.state);
        if (pendingEntry) { await mutate(userId, c, parent, "cancel_order", {}, check); blocked = true; continue; }
        const quantity = Math.min(remaining, Number(parent.request.exitQuantity || remaining));
        if (!(quantity > 0) || Math.abs(quantity / Number(q.lotSize) - Math.round(quantity / Number(q.lotSize))) > 1e-8) throw fail("Exit quantity violates current instrument lot size.");
        if (!Number.isFinite(Number(position.availableQuantity)) || quantity > Number(position.availableQuantity)) {
          const restored = await createChild(userId, c, parent, "STOP", remaining, {});
          await mutate(userId, c, restored, "place_order", {}, check);
          await run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { protectionState: "STOP_PENDING", request: { ...parent.request, targetSuspended: true, manualExitRequested: false, strategyExitRequested: false } } }));
          await ctl.suspend(userId, "Sellable quantity was not released after stop cancellation; native stop restored for operator review.", "EXIT_QUANTITY_UNAVAILABLE");
          blocked = true; continue;
        }
        const next = await createChild(userId, c, parent, "EXIT", quantity, { reason: parent.request.manualExitRequested ? "OPERATOR_EXIT" : parent.request.strategyExitRequested ? "STRATEGY_EXIT" : "TAKE_PROFIT", approvalId: parent.request.exitApprovalId || null, exitDecisionId: parent.request.exitDecisionId || null });
        await submitExit(userId, c, parent, next, check);
        blocked = true; continue;
      }
      if (stop && targetHit && parent.protectionState === "PROTECTED") {
        // Confirm entry cancellation before cancelling its stop, so late entry fills
        // cannot reopen exposure after the target has exited.
        if (["SUBMITTED", "PARTIAL"].includes(parent.state)) { await mutate(userId, c, parent, "cancel_order", {}, check); blocked = true; continue; }
        await run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { protectionState: "TARGET_CANCEL_PENDING" } }));
        await mutate(userId, c, stop, "cancel_order", {}, check); blocked = true; continue;
      }
      await run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { protectionState: "PROTECTED" } }));
    }
    return !blocked;
  }
  async function tickUser(userId) {
    let c = await ctl.control(userId); if (!c || c.mode === "PAPER_AUTONOMOUS" || c.status === "DISABLED") return;
    return leaseService.withLease(`execution:${userId}`, async (check) => {
      try {
        c = await ctl.control(userId);
        if (!c || c.mode === "PAPER_AUTONOMOUS" || c.status === "DISABLED") return;
        verifyAuthorization(c.authorization, { userId, mode: c.mode, policy: c.policy, env, now: now() });
        const snapshot = await ctl.reconcile(userId, { protectionOnly: true });
        const entries = await run((db) => db.executionIntent.findMany({ where: { userId, purpose: "ENTRY", state: { in: ["SUBMITTED", "PARTIAL"] } } }));
        for (const entry of entries) if (c.status !== "ACTIVE" || now() - new Date(entry.createdAt).getTime() > c.policy.maxEntryAgeMs) {
          await mutate(userId, c, entry, "cancel_order", {}, check);
          await ctl.event(userId, "ENTRY_CANCELLED", "Unfilled entry remainder cancelled by age limit or operator suspension.", "INFO", null, entry.id);
        }
        const protectedPositions = await maintain(userId, c, snapshot, check);
        if (snapshot.accountChanged) { await ctl.suspend(userId, "Broker cash differs from tracked fills/known fees; native protection maintained while cash activity requires review.", "CASH_RECONCILIATION_MISMATCH"); return; }
        const loss = (snapshot.dayStartEquity - snapshot.equity) / snapshot.dayStartEquity * 100;
        const dd = (snapshot.highWaterEquity - snapshot.equity) / snapshot.highWaterEquity * 100;
        if (loss >= c.policy.maxDailyLossPct || dd >= c.policy.maxDrawdownPct) {
          await ctl.suspend(userId, "Account loss/drawdown limit breached.", "LOSS_LIMIT"); return;
        }
        if (!protectedPositions || c.status !== "ACTIVE" || c.mode !== "LIVE_AUTONOMOUS") return;
        const prepared = await run((db) => db.executionIntent.findMany({ where: { userId, parentIntentId: null, purpose: { in: ["ENTRY", "EXIT"] }, state: "PREPARED" }, orderBy: { createdAt: "asc" }, take: 1 }));
        if (prepared.length) await ctl.dispatch(userId, prepared[0].id, { leaseHeld: true, check });
      } catch (error) { await ctl.suspend(userId, error.message, error.code || "RECOVERY_FAILED"); }
    });
  }
  return { tickUser, maintain, mutate };
}
module.exports = { createLiveLifecycle };
