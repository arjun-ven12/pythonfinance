const { validatePolicy, riskDecision, policyHash, fail, finite } = require("./executionPolicy");
const { verifyAuthorization, issuePermit } = require("./liveAuthorization");
const { normalizeOrders, trackedRemaining } = require("./brokerSnapshot");
const { dispatchDeadline, assertDispatchWindow } = require("./dispatchWindow");
const ACTIVE_STATES = ["PREPARED", "SUBMITTING", "UNKNOWN", "SUBMITTED", "PARTIAL", "CANCEL_PENDING", "MODIFYING"];
const TERMINAL = new Set(["FILLED", "CANCELLED", "REJECTED", "EXPIRED"]);
const ACCEPTED = new Set(["SUBMITTED", "PARTIAL", "FILLED"]);
function orderState(raw) {
  const status = String(raw?.status || raw?.order_status || "").toUpperCase().replace(/^ORDERSTATUS\./, "");
  if (["FILLED", "FILLED_ALL"].includes(status)) return "FILLED";
  if (["PARTIAL", "FILLED_PART", "PARTIALLY_FILLED"].includes(status)) return "PARTIAL";
  if (["CANCELLED", "CANCELED", "CANCELLED_ALL", "CANCELLED_PART", "DELETED"].includes(status)) return "CANCELLED";
  if (["REJECTED", "FAILED", "SUBMIT_FAILED", "DISABLED"].includes(status)) return "REJECTED";
  if (["EXPIRED"].includes(status)) return "EXPIRED";
  if (["SUBMITTED", "SUBMITTING", "WAITING_SUBMIT", "WAITING_SUBMISSION", "ACCEPTED"].includes(status)) return status.includes("WAITING") || status === "SUBMITTING" ? "SUBMITTING" : "SUBMITTED";
  return "UNKNOWN";
}
function brokerId(order) { return String(order?.brokerOrderId || order?.order_id || ""); }
function filled(order) { return Number(order?.filledQuantity ?? order?.dealt_qty ?? 0); }
function remark(order) { return String(order?.clientOrderId || order?.remark || ""); }
function json(value) { return JSON.parse(JSON.stringify(value)); }
function createExecutionController({ prisma, leaseService, getAdapter, getBrokerInput, getPortfolioForUser,
  getQuote, marketSessionOpen, getApprovedStrategy, processPaper, startPaperScheduler, writeUserSetting,
  readUserSetting, authorizeLive = async () => {}, notify = async () => {}, env = process.env, now = () => Date.now() }) {
  const bootAt = now();
  const run = (fn) => prisma.run(fn);
  const control = (userId) => run((db) => db.executionControl.findUnique({ where: { userId } }));
  async function event(userId, eventType, message, severity = "INFO", payload = null, intentId = null) {
    const recorded = await run((db) => db.executionEvent.create({ data: { userId, eventType, message, severity, payload: payload == null ? undefined : json(payload), intentId } }));
    if (["PAPER_ORDER_FILLED", "ACTIVATED"].includes(eventType)) await require('../../mobile/mobilePush').queuePush(userId, { id: `execution:${recorded.id}`, category: eventType === 'ACTIVATED' ? 'STRATEGY' : 'TRADE' }).catch(() => console.warn('Mobile activity delivery could not be queued.'));
    if (["HIGH", "CRITICAL"].includes(severity)) await notify(userId, { eventType, message, severity }).catch(() => {});
  }
  async function reserveMutation(userId, accountId, intentId, entry = false, transaction = null) {
    const reserve = async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`live-account:${accountId}`}))`;
      const count = await tx.executionEvent.count({ where: { eventType: "BROKER_MUTATION_RESERVED", payload: { path: ["accountId"], equals: accountId }, createdAt: { gt: new Date(now() - 30000) } } });
      if (count >= (entry ? 8 : 10)) throw fail("Broker mutation budget reached; entries leave capacity for protection.", "BROKER_RATE_LIMIT");
      await tx.executionEvent.create({ data: { userId, intentId, eventType: "BROKER_MUTATION_RESERVED", message: "Reserved deterministic broker mutation budget.", payload: { accountId }, createdAt: new Date(now()) } });
    };
    if (transaction) return reserve(transaction);
    return run((db) => db.$transaction(reserve));
  }
  async function suspend(userId, reason, code = "SUSPENDED") {
    const previous = await control(userId);
    if (previous?.status === "SUSPENDED" && previous.lastError === reason) return;
    await run((db) => db.executionControl.updateMany({ where: { userId }, data: { status: "SUSPENDED", lastError: reason, generation: { increment: 1 } } }));
    await event(userId, code, reason, "CRITICAL");
  }
  async function configure(userId, input, leaseHeld = false) {
    if (!leaseHeld) return leaseService.withLease(`execution:${userId}`, () => configure(userId, input, true));
    const p = validatePolicy(input.policy, input.mode);
    if (input.mode !== "PAPER_AUTONOMOUS") {
      await authorizeLive(userId);
      const broker = await getBrokerInput(userId);
      p.brokerFingerprint = policyHash({ provider: broker.provider, accountId: String(broker.accountId || broker.defaultAccId || ""), host: broker.host, port: broker.port, market: broker.market, securityFirm: broker.securityFirm });
    }
    const active = await control(userId);
    if (active?.status === "ACTIVE") throw fail("Stop execution before changing its policy.");
    if (active?.mode !== "PAPER_AUTONOMOUS" && active?.snapshot?.positions?.some((p) => Number(p.quantity) !== 0)) throw fail("Close and reconcile existing live positions before changing policy/account.");
    const unclosed = await run((db) => db.executionIntent.count({ where: { userId, mode: { not: "PAPER_AUTONOMOUS" }, purpose: "ENTRY", filledQuantity: { gt: 0 }, protectionState: { not: "CLOSED" } } }));
    if (unclosed) throw fail("Existing live positions still require their original protection policy.");
    const unresolved = await run((db) => db.executionIntent.count({ where: { userId, state: { in: ACTIVE_STATES } } }));
    if (unresolved) throw fail("Reconcile all outstanding intents before changing account/mode.");
    const result = await run((db) => db.executionControl.upsert({ where: { userId },
      create: { userId, mode: input.mode, policy: p, accountId: p.accountId, currency: p.currency },
      update: { mode: input.mode, policy: p, accountId: p.accountId, currency: p.currency, status: "DISABLED", authorization: null,
        lastReconciledAt: null, snapshot: null, baselineEquity: null, dayStartEquity: null, highWaterEquity: null, equityDay: null, generation: { increment: 1 } },
    }));
    await event(userId, "CONFIGURED", "Execution policy saved; execution remains disabled.", "INFO", { policyHash: policyHash(p), mode: input.mode });
    return result;
  }
  async function activate(userId, envelope, leaseHeld = false) {
    if (!leaseHeld) return leaseService.withLease(`execution:${userId}`, () => activate(userId, envelope, true));
    const c = await control(userId);
    if (!c) throw fail("Configure execution first.");
    validatePolicy(c.policy, c.mode);
    if (c.mode === "PAPER_AUTONOMOUS" && (await getBrokerInput(userId)).provider !== "INTERNAL_PAPER") throw fail("Select Internal Paper in Broker Center before paper activation.");
    for (const id of c.policy.strategyVersionIds) if (!(await getApprovedStrategy(userId, id))) throw fail("Every allowed strategy must be active and owned by this user.");
    if (c.mode !== "PAPER_AUTONOMOUS") {
      await authorizeLive(userId);
      verifyAuthorization(envelope, { userId, mode: c.mode, policy: c.policy, env, now: now() });
    }
    await run((db) => db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`live-account:${c.accountId}`}))`;
      const other = await tx.executionControl.findFirst({ where: { accountId: c.accountId, userId: { not: userId }, mode: { not: "PAPER_AUTONOMOUS" }, status: { not: "DISABLED" } } });
      if (c.mode !== "PAPER_AUTONOMOUS" && other) throw fail("This live account already has a controller, including suspended recovery.");
      const claimed = await tx.executionControl.updateMany({ where: { userId, generation: c.generation, status: c.status }, data: { status: "RECOVERING", authorization: c.mode === "PAPER_AUTONOMOUS" ? undefined : envelope, generation: { increment: 1 }, lastError: null, lastReconciledAt: null } });
      if (claimed.count !== 1) throw fail("Execution changed during activation.", "ACTIVATION_CHANGED");
    }));
    try {
      const initial = await reconcile(userId);
      if (c.mode !== "PAPER_AUTONOMOUS" && (!initial.protectionVerified || !initial.positionsProtected || c.policy.markets.some((m) => !initial.markets?.includes(m)))) throw fail("Account permissions or native protection are not ready for activation.", "PROTECTION_UNVERIFIED");
      const activated = await run((db) => db.executionControl.updateMany({ where: { userId, generation: c.generation + 1, status: "RECOVERING" }, data: { status: "ACTIVE" } }));
      if (activated.count !== 1) throw fail("Activation was stopped or superseded.", "ACTIVATION_CHANGED");
      await assertCurrent(userId, { ...c, generation: c.generation + 1 });
      if (c.mode !== "PAPER_AUTONOMOUS") await run((db) => db.brokerConfig.updateMany({ where: { userId, provider: "MOOMOO" }, data: { executionMode: c.mode } }));
      if (c.mode === "PAPER_AUTONOMOUS") {
        await writeUserSetting(userId, "execution_settings", { ...(await readUserSetting(userId, "execution_settings", {})), execution_mode: "FULL_AUTOMATION" });
      }
      if (c.mode !== "LIVE_SUPERVISED") await startPaperScheduler(userId, c.policy);
      await assertCurrent(userId, { ...c, generation: c.generation + 1 });
      await event(userId, "ACTIVATED", `${c.mode} activated after reconciliation.`);
    } catch (error) {
      const latest = await control(userId);
      if (latest?.generation === c.generation + 1 && latest.status !== "SUSPENDED") await suspend(userId, error.message, "ACTIVATION_FAILED");
      throw error;
    }
    return status(userId);
  }
  async function stop(userId) {
    await suspend(userId, "Operator emergency stop: new entries disabled. Broker-held stops are preserved.", "KILL_SWITCH");
    // Do not liquidate positions or remove native stops implicitly.
    return status(userId);
  }
  async function brokerContext(userId, c) {
    const input = await getBrokerInput(userId);
    if (input.provider !== "MOOMOO" || String(input.accountId || input.defaultAccId) !== c.accountId || (input.tradeEnv || input.defaultTrdEnv) !== "REAL") throw fail("Moomoo live account configuration changed.", "ACCOUNT_CHANGED");
    const fingerprint = policyHash({ provider: input.provider, accountId: String(input.accountId || input.defaultAccId || ""), host: input.host, port: input.port, market: input.market, securityFirm: input.securityFirm });
    if (c.policy.brokerFingerprint && fingerprint !== c.policy.brokerFingerprint) throw fail("Broker endpoint/market/account configuration changed.", "ACCOUNT_CHANGED");
    return { adapter: await getAdapter(userId), input: { ...input, accountId: c.accountId, currency: c.currency } };
  }
  async function reconcile(userId, { acknowledgeCash = false, protectionOnly = false } = {}) {
    const c = await control(userId); if (!c) throw fail("Execution policy is missing.");
    let cashAdjustment = 0;
    let s;
    if (c.mode === "PAPER_AUTONOMOUS") {
      const portfolio = (await getPortfolioForUser(userId)).ledgerState;
      s = { accountId: "INTERNAL_PAPER", currency: c.currency, cash: Number(portfolio.cash), buyingPower: Number(portfolio.cash), equity: Number(portfolio.equity),
        positions: Object.values(portfolio.positions || {}).map((p) => ({ ...p, marketValue: Number(p.quantity) * Number(p.last_price || p.avg_price), availableQuantity: Number(p.quantity) })),
        orders: [], fills: [], markets: c.policy.markets, authenticated: true, environment: "SIMULATE", timestamp: new Date(now()).toISOString() };
    } else {
      const { adapter, input } = await brokerContext(userId, c);
      s = await adapter.getLiveSnapshot(userId, input);
      if (!Number.isFinite(Date.parse(s.timestamp)) || now() - Date.parse(s.timestamp) > 30000 || Date.parse(s.timestamp) > now() + 1000) throw fail("Broker reconciliation snapshot is stale.", "STALE_ACCOUNT");
      if (s.accountId !== c.accountId || s.currency !== c.currency || s.environment !== "REAL" || s.authenticated !== true) throw fail("Broker account identity/authentication mismatch.", "ACCOUNT_CHANGED");
      for (const key of ["cash", "buyingPower", "equity"]) s[key] = finite(s[key], key, key === "equity" ? 0.000001 : 0);
      if (!Array.isArray(s.positions) || !Array.isArray(s.orders) || !Array.isArray(s.fills)) throw fail("Broker state is incomplete.", "RECONCILIATION_FAILED");
      s.orders = normalizeOrders(s.orders);
      s.positionsProtected = s.positions.every((position) => {
        const stops = s.orders.filter((order) => String(order.code || "").replace(/^[A-Z]+\./, "") === position.symbol.replace(/\.SI$/, "") &&
          String(order.order_type || "").endsWith("STOP") && String(order.trd_side || "").endsWith("SELL") && ["SUBMITTED", "PARTIAL"].includes(orderState(order)));
        const protectedQty = stops.reduce((sum, order) => sum + Number(order.qty || 0) - Number(order.dealt_qty || 0), 0);
        return Math.abs(protectedQty - Number(position.quantity)) < 1e-8;
      });
      await syncIntents(userId, s);
      const unresolved = await run((db) => db.executionIntent.count({ where: { userId, state: { in: ["SUBMITTING", "UNKNOWN", "CANCEL_PENDING"] } } }));
      if (unresolved) throw fail("An uncertain broker mutation requires reconciliation.", "UNCERTAIN_SUBMISSION");
      const ours = await run((db) => db.executionIntent.findMany({ where: { userId, accountId: c.accountId }, select: { id: true, symbol: true } }));
      const knownIds = new Set(ours.map((item) => item.id));
      const activeExternal = s.orders.some((order) => !TERMINAL.has(orderState(order)) && !knownIds.has(remark(order)));
      if (activeExternal) throw fail("Untracked broker orders require operator reconciliation.", "RECONCILIATION_MISMATCH");
      if (s.positions.some((position) => !c.policy.symbols.includes(position.symbol) || Number(position.quantity) < 0 || position.currency !== c.currency)) throw fail("Unexpected or short broker position.", "RECONCILIATION_MISMATCH");
      const tracked = await run((db) => db.executionIntent.findMany({ where: { userId, accountId: c.accountId, filledQuantity: { gt: 0 } }, select: { id: true, parentIntentId: true, purpose: true, protectionState: true, symbol: true, side: true, filledQuantity: true } }));
      const expected = new Map();
      for (const item of tracked) expected.set(item.symbol, (expected.get(item.symbol) || 0) + (item.side === "BUY" ? 1 : -1) * item.filledQuantity);
      for (const symbol of new Set([...expected.keys(), ...s.positions.map((p) => p.symbol)])) {
        if (Math.abs((expected.get(symbol) || 0) - Number(s.positions.find((p) => p.symbol === symbol)?.quantity || 0)) > 1e-8) throw fail("Broker positions differ from tracked executions; investigate manual trades/corporate actions.", "RECONCILIATION_MISMATCH");
      }
      // Repair closure from older deployments too: a closed parent with net
      // tracked exposure cannot disappear from protection maintenance.
      const exitedByParent = new Map();
      for (const item of tracked) if (item.parentIntentId && item.side === "SELL") exitedByParent.set(item.parentIntentId, (exitedByParent.get(item.parentIntentId) || 0) + item.filledQuantity);
      for (const item of tracked) if (item.purpose === "ENTRY" && item.protectionState === "CLOSED" && item.filledQuantity > (exitedByParent.get(item.id) || 0) + 1e-8) {
        await run((db) => db.executionIntent.update({ where: { id: item.id }, data: { protectionState: "RECOVERING" } }));
        await event(userId, "LATE_ENTRY_FILL", "Reopened tracked exposure requires broker-confirmed protection.", "HIGH", null, item.id);
      }
      if (c.snapshot?.accountId === s.accountId) {
        const priorDeals = new Set((c.snapshot.fills || []).map((f) => String(f.deal_id || f.executionId)));
        const byOrder = new Map(s.orders.map((o) => [brokerId(o), o]));
        let cashDelta = 0;
        for (const fill of s.fills.filter((f) => !priorDeals.has(String(f.deal_id || f.executionId)))) {
          const sourceOrder = byOrder.get(String(fill.order_id || fill.brokerOrderId));
          if (!sourceOrder || !knownIds.has(remark(sourceOrder))) throw fail("An untracked broker fill requires operator review.", "RECONCILIATION_MISMATCH");
          const side = String(sourceOrder.trd_side || fill.side || "").split(".").at(-1);
          if (!["BUY", "SELL"].includes(side)) throw fail("A new fill cannot be attributed to a cash movement.", "RECONCILIATION_MISMATCH");
          cashDelta += (side === "BUY" ? -1 : 1) * finite(fill.qty ?? fill.quantity, "fill quantity", 0.000001) * finite(fill.price, "fill price", 0.000001);
        }
        if (s.feeStatus === "AVAILABLE") {
          const priorFees = new Map((c.snapshot.fees || []).map((f) => [String(f.order_id), finite(f.fee_amount, "broker fee")]));
          cashDelta -= (s.fees || []).reduce((sum, f) => sum + finite(f.fee_amount, "broker fee") - (priorFees.get(String(f.order_id)) || 0), 0);
        }
        // Unknown deposits, withdrawals, dividends or settlement changes require
        // operator review rather than silently resetting the risk baseline.
        const difference = s.cash - (Number(c.snapshot.cash) - Number(c.snapshot.unacknowledgedCash || 0)) - cashDelta;
        if (Math.abs(difference) > 0.02) {
          if (acknowledgeCash && c.status === "SUSPENDED") {
            cashAdjustment = difference;
            await event(userId, "CASH_ADJUSTMENT_ACKNOWLEDGED", "Operator acknowledged external cash movement; execution remains suspended and risk baselines retain trading losses.", "HIGH", { amount: difference, currency: c.currency });
          } else if (protectionOnly) {
            s.accountChanged = true; s.unacknowledgedCash = difference;
          } else throw fail("Broker cash differs from tracked fills/known fees; review account cash activity.", "CASH_RECONCILIATION_MISMATCH");
        }
      }
    }
    finite(s.equity, "equity", 0.000001);
    const day = new Date(now()).toISOString().slice(0, 10);
    s.dayStartEquity = c.equityDay === day ? Number(c.dayStartEquity) + cashAdjustment : Number(s.equity) - Number(s.unacknowledgedCash || 0);
    s.highWaterEquity = Math.max(Number(c.highWaterEquity || s.equity) + cashAdjustment, Number(s.equity) - Number(s.unacknowledgedCash || 0));
    finite(s.dayStartEquity, "adjusted daily baseline", 0.000001);
    s.protectionVerified = c.mode === "PAPER_AUTONOMOUS" || Boolean(c.authorization?.claims?.acceptance?.nativeStop === "PASSED" && s.sdkOrderTypes?.includes("STOP"));
    s.reconciled = true;
    await run((db) => db.executionControl.update({ where: { userId }, data: { snapshot: json(s), lastReconciledAt: new Date(now()),
      baselineEquity: c.baselineEquity == null ? s.equity : Number(c.baselineEquity) + cashAdjustment, dayStartEquity: s.dayStartEquity, highWaterEquity: s.highWaterEquity, equityDay: day } }));
    return s;
  }
  async function syncIntents(userId, snapshot) {
    const intents = await run((db) => db.executionIntent.findMany({ where: { userId, mode: { in: ["LIVE_SUPERVISED", "LIVE_AUTONOMOUS"] }, OR: [
      { state: { in: ACTIVE_STATES } }, { purpose: "ENTRY", protectionState: { not: "CLOSED" } }, { createdAt: { gte: new Date(now() - 90 * 86400000) } },
    ] }, orderBy: { createdAt: "desc" } }));
    const byRemark = new Map(); for (const order of snapshot.orders) if (remark(order)) byRemark.set(remark(order), order);
    const fillsByOrder = new Map();
    for (const fill of snapshot.fills) {
      const id = String(fill.order_id || fill.brokerOrderId);
      if (!fillsByOrder.has(id)) fillsByOrder.set(id, []);
      fillsByOrder.get(id).push(fill);
    }
    const feesByOrder = new Map((snapshot.fees || []).map(fee => [String(fee.order_id), fee]));
    for (const intent of intents) {
      const order = byRemark.get(intent.id); if (!order) continue; // Absence is never proof of non-submission.
      let state = orderState(order); const totalFilled = filled(order);
      const actualQuantity = finite(order.quantity ?? order.qty, "broker order quantity", 0.000001);
      const expectedQuantity = Number(intent.request.quantity ?? intent.quantity);
      if (["UNKNOWN", "MODIFYING"].includes(intent.state) && intent.request.quantity != null && actualQuantity !== expectedQuantity) state = "UNKNOWN";
      else if (actualQuantity !== expectedQuantity) throw fail("Broker order quantity changed outside its tracked mutation.", "RECONCILIATION_MISMATCH");
      const actualSide = String(order.trd_side || order.side || "").split(".").at(-1);
      const actualType = String(order.order_type || order.orderType || "").split(".").at(-1);
      const expectedTypes = intent.orderType === "LIMIT" ? ["NORMAL", "LIMIT"] : [intent.orderType];
      const actualSymbol = String(order.code || "").replace(/^[A-Z]+\./, "");
      if (actualSide !== intent.side || !expectedTypes.includes(actualType) || actualSymbol !== intent.symbol.replace(/\.SI$/, "")) throw fail("Broker order instrument/side/type changed unexpectedly.", "RECONCILIATION_MISMATCH");
      if (intent.purpose === "STOP" && Math.abs(finite(order.aux_price, "broker stop trigger", 0.000001) - Number(intent.stopPrice)) > 1e-8) throw fail("Broker stop trigger differs from its approved protection.", "PROTECTION_UNVERIFIED");
      if (intent.orderType === "LIMIT" && (!Number.isFinite(Number(order.price)) || Math.abs(Number(order.price) - intent.limitPrice) > 1e-8)) throw fail("Broker entry price changed unexpectedly.", "RECONCILIATION_MISMATCH");
      if (intent.request.cancelRequested && !TERMINAL.has(state)) state = "CANCEL_PENDING";
      if (!Number.isFinite(totalFilled) || totalFilled < intent.filledQuantity || totalFilled > Math.max(intent.quantity, Number(intent.request.quantity || 0))) throw fail("Invalid or regressing broker filled quantity.", "RECONCILIATION_MISMATCH");
      await run((db) => db.$transaction(async (tx) => {
        const common = await tx.brokerOrder.upsert({ where: { userId_clientOrderId: { userId, clientOrderId: intent.id } }, update: {},
          create: { userId, clientOrderId: intent.id, broker: "MOOMOO", mode: intent.mode, symbol: intent.symbol, side: intent.side, orderType: intent.orderType,
            quantity: actualQuantity, filledQuantity: totalFilled, remainingQuantity: Math.max(0, actualQuantity - totalFilled), limitPrice: intent.limitPrice,
            status: state, brokerOrderId: brokerId(order), lastUpdatedAt: new Date(now()), metadata: { accountId: intent.accountId, executionIntentId: intent.id } } });
        {
          await tx.brokerOrder.update({ where: { id: common.id }, data: { brokerOrderId: brokerId(order), status: state,
            quantity: actualQuantity, filledQuantity: totalFilled, remainingQuantity: Math.max(0, actualQuantity - totalFilled), lastSyncedAt: new Date(now()), lastUpdatedAt: new Date(now()),
            metadata: { ...common.metadata, ...(feesByOrder.has(brokerId(order)) ? { brokerFee: feesByOrder.get(brokerId(order)), feeCurrency: snapshot.currency } : {}) } } });
          for (const fill of fillsByOrder.get(brokerId(order)) || []) {
            const executionId = String(fill.deal_id || fill.executionId || "");
            if (!executionId) throw fail("Broker execution has no stable fill ID.", "RECONCILIATION_MISMATCH");
            const timestamp = fill.create_time || fill.filledAt;
            const at = Date.parse(timestamp);
            if (!Number.isFinite(at)) throw fail("Broker fill timestamp is invalid.");
            await tx.brokerFill.upsert({ where: { userId_executionId: { userId, executionId } }, update: { raw: json(fill), ...(fill.commission == null ? {} : { commission: Number(fill.commission) }) },
              create: { userId, brokerOrderId: common.id, symbol: intent.symbol, side: intent.side, quantity: Number(fill.qty ?? fill.quantity), price: Number(fill.price),
                commission: fill.commission == null ? null : Number(fill.commission), filledAt: new Date(at), executionId, raw: json(fill) } });
            await require('../../mobile/mobilePush').queuePush(userId, { id: `fill:${executionId}`, category: 'TRADE' }, tx);
          }
        }
        if (intent.approvalId && !intent.request.exitDecisionId && totalFilled > 0 && TERMINAL.has(state)) await tx.approvalRequest.updateMany({ where: { id: intent.approvalId, userId, status: { in: ["PENDING", "APPROVED"] } }, data: { status: "EXECUTED", decidedAt: new Date(now()), decisionNote: "Executed in the live broker account; not mirrored into paper accounting." } });
        await tx.executionIntent.update({ where: { id: intent.id }, data: { orderId: common.id, state, filledQuantity: totalFilled, quantity: actualQuantity, lastSyncedAt: new Date(now()),
          reservedNotional: TERMINAL.has(state) ? 0 : Number(intent.limitPrice || 0) * Math.max(0, intent.quantity - totalFilled), request: { ...intent.request, brokerOrderId: brokerId(order) } } });
      }));
    }
    // Reconcile allocation completion from actual child fills, including late reports.
    const reductions = await run(db => db.executionIntent.findMany({ where: { userId, purpose: "EXIT_DECISION", state: { in: ["DELEGATED", "EXIT_INCOMPLETE"] } } }));
    for (const reduction of reductions) {
      const exits = await run(db => db.executionIntent.findMany({ where: { userId, purpose: "EXIT", request: { path: ["exitDecisionId"], equals: reduction.id } } }));
      const owned = exits.filter(exit => exit.request.exitDecisionId === reduction.id);
      const quantity = owned.reduce((sum, exit) => sum + exit.filledQuantity, 0);
      if (quantity > reduction.quantity + 1e-8) throw fail("Reduction fills exceed authorized quantity.", "RECONCILIATION_MISMATCH");
      const complete = Math.abs(quantity - reduction.quantity) <= 1e-8;
      const incomplete = owned.some(exit => ["CANCELLED", "REJECTED", "EXPIRED"].includes(exit.state));
      await run(db => db.$transaction(async tx => {
        await tx.executionIntent.update({ where: { id: reduction.id }, data: { state: complete ? "COMPLETED" : incomplete ? "EXIT_INCOMPLETE" : "DELEGATED",
          request: { ...reduction.request, executedQuantity: quantity }, lastSyncedAt: new Date(now()) } });
        if (complete && reduction.approvalId) await tx.approvalRequest.updateMany({ where: { id: reduction.approvalId, userId, status: { in: ["PENDING", "APPROVED"] } }, data: { status: "EXECUTED", decidedAt: new Date(now()), decisionNote: "Authorized reduction filled across reconciled live entry lots." } });
      }));
    }
  }

  async function assertCurrent(userId, expected, check = () => {}) {
    check(); if (check.verify) await check.verify();
    const current = await control(userId);
    if (!current || !expected || current.generation !== expected.generation || current.status !== "ACTIVE") throw fail("Execution was stopped or reconfigured.", "ACTIVATION_CHANGED");
    if (current.mode !== "PAPER_AUTONOMOUS") verifyAuthorization(current.authorization, { userId, mode: current.mode, policy: current.policy, env, now: now() });
    return current;
  }
  async function quoteFor(userId, c, symbol) {
    if (c.mode !== "PAPER_AUTONOMOUS") { const { adapter, input } = await brokerContext(userId, c); return adapter.getLiveQuote(userId, symbol, input); }
    const payload = await getQuote(userId, symbol); const q = payload.quote || payload.marketData || {};
    return { bid: Number(q.bid || q.last), ask: Number(q.ask || q.last), timestamp: payload.lastUpdated || q.timestamp,
      lotSize: symbol.endsWith(".SI") ? 100 : 1, tickSize: Number(q.last) >= 1 ? 0.01 : 0.0001,
      source: payload.provider || payload.source || "UNVERIFIED", halted: q.halted === true || q.suspension === true, tradable: !payload.isStale && payload.source !== "SCANNER_CACHE" };
  }
  async function prepare(userId, input) {
    const c = await control(userId); if (!c) throw fail("Configure execution first.");
    const request = { ...input, orderType: "LIMIT", market: input.symbol?.endsWith(".SI") ? "SG" : "US" };
    if (typeof request.idempotencyKey !== "string" || !/^[A-Za-z0-9:._-]{1,160}$/.test(request.idempotencyKey)) throw fail("A stable decision idempotency key is required.");
    if (c.mode !== "PAPER_AUTONOMOUS" && !request.approvalId && c.mode === "LIVE_SUPERVISED") throw fail("Supervised orders require an approved proposal.");
    const existing = await run((db) => db.executionIntent.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey: request.idempotencyKey } } }));
    if (existing) return existing;
    if (!(await getApprovedStrategy(userId, request.strategyVersionId))) throw fail("Strategy must be owned and active.");
    return run((db) => db.executionIntent.create({ data: { userId, idempotencyKey: request.idempotencyKey, mode: c.mode, accountId: c.accountId,
      symbol: request.symbol, side: request.side, quantity: finite(request.quantity, "quantity", 0.000001), orderType: "LIMIT",
      limitPrice: finite(request.limitPrice, "limitPrice", 0.000001), stopPrice: request.stopPrice, targetPrice: request.targetPrice,
      strategyVersionId: request.strategyVersionId, approvalId: request.approvalId, request: json(request), createdAt: new Date(now()), purpose: request.side === "SELL" ? "EXIT" : "ENTRY" } }));
  }
  async function queueExit(userId, parentId, { quantity = null, approvalId = null } = {}, { leaseHeld = false, check = () => {} } = {}) {
    if (!leaseHeld) return leaseService.withLease(`execution:${userId}`, (verify) => queueExit(userId, parentId, { quantity, approvalId }, { leaseHeld: true, check: verify }));
    const c = await control(userId);
    if (!c || c.mode === "PAPER_AUTONOMOUS" || c.status === "DISABLED") throw fail("A configured live lifecycle is required.");
    verifyAuthorization(c.authorization, { userId, mode: c.mode, policy: c.policy, env, now: now() });
    const snapshot = await reconcile(userId);
    const parent = await run((db) => db.executionIntent.findFirst({ where: { id: parentId, userId, purpose: "ENTRY", filledQuantity: { gt: 0 }, protectionState: { not: "CLOSED" } } }));
    if (!parent) throw fail("Tracked live position not found.");
    const children = await run(db => db.executionIntent.findMany({ where: { userId, parentIntentId: parent.id } }));
    const remaining = trackedRemaining(parent, children);
    if (remaining > Number(snapshot.positions.find(p => p.symbol === parent.symbol)?.quantity || 0)) throw fail("Tracked reduction exceeds the broker position.", "RECONCILIATION_MISMATCH");
    if (quantity != null) finite(quantity, "exit quantity", 0.000001, remaining);
    if (remaining <= 0) throw fail("No remaining live position.");
    const quote = await quoteFor(userId, c, parent.symbol);
    const lot = finite(quote.lotSize, "exit lot size", 1);
    const exitQty = quantity ?? remaining;
    if (Math.abs(exitQty / lot - Math.round(exitQty / lot)) > 1e-8) throw fail("Position reduction violates current instrument lot size.", "INSTRUMENT_RULES");
    const inProgress = await run((db) => db.executionIntent.count({ where: { userId, parentIntentId: parent.id, purpose: "EXIT", state: { in: ACTIVE_STATES } } }));
    if (inProgress || parent.request.manualExitRequested || parent.request.strategyExitRequested || parent.protectionState === "TARGET_CANCEL_PENDING") throw fail("A position exit is already in progress.", "DUPLICATE_ORDER");
    check(); if (check.verify) await check.verify();
    const current = await control(userId); if (current.generation !== c.generation) throw fail("Exit authority changed.");
    await run((db) => db.executionIntent.update({ where: { id: parent.id }, data: { request: { ...parent.request, manualExitRequested: !approvalId, strategyExitRequested: Boolean(approvalId), targetSuspended: false, exitQuantity: quantity, exitApprovalId: approvalId, exitDecisionId: null } } }));
    await event(userId, "EXIT_REQUESTED", "Position reduction queued for reconciled cancellation, exit and stop restoration.", "INFO", { quantity: quantity ?? remaining, approvalId }, parent.id);
    return parent;
  }
  async function dispatchInternal(userId, intentId, { authorizedByHuman = false, check = () => {}, leaseHeld = false } = {}) {
    if (!leaseHeld) return leaseService.withLease(`execution:${userId}`, (verify) => dispatchInternal(userId, intentId, { authorizedByHuman, check: verify, leaseHeld: true }));
    const c = await control(userId);
    await authorizeLive(userId);
    await assertCurrent(userId, c, check);
    if (c.mode === "PAPER_AUTONOMOUS") throw fail("Paper proposals execute through the existing paper runner.");
    const intent = await run((db) => db.executionIntent.findFirst({ where: { id: intentId, userId } }));
    if (!intent || intent.mode !== c.mode || intent.accountId !== c.accountId) throw fail("Intent/account mismatch.");
    if (intent.state !== "PREPARED") return intent;
    if (now() - new Date(intent.createdAt).getTime() > c.policy.maxSignalAgeMs) {
      await run((db) => db.executionIntent.update({ where: { id: intent.id }, data: { state: "EXPIRED" } }));
      throw fail("Execution decision expired.", "STALE_SIGNAL");
    }
    if (c.mode === "LIVE_SUPERVISED" && !authorizedByHuman) throw fail("An explicit human execution action is required.", "HUMAN_AUTHORIZATION_REQUIRED");
    if (intent.approvalId) {
      const approval = await run((db) => db.approvalRequest.findFirst({ where: { id: intent.approvalId, userId } }));
      if (!approval || (c.mode === "LIVE_SUPERVISED" ? approval.status !== "APPROVED" : !["APPROVED", "PENDING"].includes(approval.status)) || approval.symbol !== intent.symbol || approval.side !== intent.side ||
          (c.mode === "LIVE_SUPERVISED" ? Number(approval.quantity) !== intent.quantity : intent.quantity > Number(approval.quantity)) ||
          (approval.raw?.strategyVersionId || approval.raw?.order?.strategyVersionId) !== intent.strategyVersionId) throw fail("Proposal approval no longer matches this order.");
    }
    const snapshot = await reconcile(userId);
    const quote = await quoteFor(userId, c, intent.symbol);
    const pending = await run((db) => db.executionIntent.findMany({ where: { accountId: c.accountId, id: { not: intent.id }, state: { in: ACTIVE_STATES.filter((state) => state !== "PREPARED") } } }));
    const today = new Date(now()); today.setUTCHours(0, 0, 0, 0);
    const dailyOrders = await run((db) => db.executionIntent.findMany({ where: { accountId: c.accountId, purpose: "ENTRY", state: { not: "PREPARED" }, createdAt: { gte: today } } }));
    // A confirmed native stop can reserve sellable shares. The reduction lane
    // cancels it and rechecks actual available quantity before its market exit.
    const riskSnapshot = intent.side === "SELL" && snapshot.positionsProtected ? { ...snapshot, positions: snapshot.positions.map((p) => ({ ...p, availableQuantity: p.quantity })) } : snapshot;
    const deadline = Math.min(dispatchDeadline(snapshot, quote, c.policy, now()), new Date(intent.createdAt).getTime() + c.policy.maxSignalAgeMs);
    const decision = riskDecision({ policy: c.policy, order: { ...intent, market: intent.request.market }, snapshot: riskSnapshot, quote, pending: intent.side === "SELL" ? pending.filter((p) => p.purpose === "EXIT") : pending, dailyOrders: dailyOrders.map((item) => ({ ...item, reservedNotional: Number(item.quantity) * Number(item.limitPrice) })),
      marketOpen: await marketSessionOpen(intent.request.market), approvedStrategy: await getApprovedStrategy(userId, intent.strategyVersionId), now: now() });
    await assertCurrent(userId, c, check);
    if (intent.side === "SELL") {
      if (!(await getApprovedStrategy(userId, intent.strategyVersionId))) throw fail("Exit strategy is not active/owned.");
      const parents = await run(db => db.executionIntent.findMany({ where: { userId, accountId: c.accountId, symbol: intent.symbol, purpose: "ENTRY", filledQuantity: { gt: 0 }, protectionState: { not: "CLOSED" } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }));
      const children = await run(db => db.executionIntent.findMany({ where: { userId, parentIntentId: { in: parents.map(p => p.id) } } }));
      const allocations = []; let needed = intent.quantity;
      for (const parent of parents) {
        if (needed <= 1e-8) break;
        const owned = children.filter(child => child.parentIntentId === parent.id);
        const remaining = trackedRemaining(parent, owned);
        if (!remaining) continue;
        if (owned.some(child => child.purpose === "EXIT" && ACTIVE_STATES.includes(child.state)) || parent.request.manualExitRequested || parent.request.strategyExitRequested || parent.protectionState === "TARGET_CANCEL_PENDING") throw fail("A position exit is already in progress.", "DUPLICATE_ORDER");
        const quantity = Math.min(needed, remaining);
        if (Math.abs(quantity / quote.lotSize - Math.round(quantity / quote.lotSize)) > 1e-8) throw fail("Allocated reduction violates current instrument lot size.", "INSTRUMENT_RULES");
        allocations.push({ parentIntentId: parent.id, quantity }); needed -= quantity;
      }
      if (needed > 1e-8) throw fail("Tracked lots cannot satisfy the authorized reduction.", "INSUFFICIENT_POSITION");
      await assertCurrent(userId, c, check);
      return run(db => db.$transaction(async tx => {
        const current = await tx.executionControl.findUnique({ where: { userId } });
        if (current.status !== "ACTIVE" || current.generation !== c.generation) throw fail("Exit authority changed.");
        assertDispatchWindow(deadline, now());
        const claimed = await tx.executionIntent.updateMany({ where: { id: intent.id, state: "PREPARED" }, data: { state: "DELEGATED", purpose: "EXIT_DECISION", riskDecision: decision,
          request: { ...intent.request, exitAllocations: allocations } } });
        if (claimed.count !== 1) throw fail("Reduction already allocated.", "DUPLICATE_ORDER");
        for (const allocation of allocations) {
          const parent = parents.find(p => p.id === allocation.parentIntentId);
          await tx.executionIntent.update({ where: { id: parent.id }, data: { request: { ...parent.request, strategyExitRequested: true, manualExitRequested: false, targetSuspended: false,
            exitQuantity: allocation.quantity, exitApprovalId: intent.approvalId, exitDecisionId: intent.id } } });
        }
        return tx.executionIntent.findUnique({ where: { id: intent.id } });
      }));
    }
    if (pending.some((item) => item.side === "BUY" && ["UNKNOWN", "SUBMITTING"].includes(item.state))) throw fail("Unknown account submission blocks new entries.");
    const common = await run((db) => db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`live-account:${c.accountId}`}))`;
      const current = await tx.executionControl.findUnique({ where: { userId } });
      if (current.status !== "ACTIVE" || current.generation !== c.generation) throw fail("Activation changed before reservation.");
      const competing = await tx.executionIntent.count({ where: { accountId: c.accountId, id: { not: intent.id }, state: { in: ["SUBMITTING", "UNKNOWN"] } } });
      if (competing) throw fail("Another account submission is unresolved.");
      await reserveMutation(userId, c.accountId, intent.id, true, tx);
      const claimed = await tx.executionIntent.updateMany({ where: { id: intent.id, state: "PREPARED" }, data: { state: "SUBMITTING", reservedNotional: decision.notional, riskDecision: decision } });
      if (claimed.count !== 1) throw fail("Intent was already claimed.", "DUPLICATE_ORDER");
      const order = await tx.brokerOrder.create({ data: { userId, clientOrderId: intent.id, broker: "MOOMOO", mode: c.mode, symbol: intent.symbol,
        side: intent.side, orderType: "LIMIT", quantity: intent.quantity, remainingQuantity: intent.quantity,
        limitPrice: intent.limitPrice, status: "PENDING_SUBMISSION", lastUpdatedAt: new Date(now()), metadata: { accountId: c.accountId, executionIntentId: intent.id } } });
      await tx.executionIntent.update({ where: { id: intent.id }, data: { orderId: order.id } }); return order;
    }));
    let dispatchStarted = false;
    try {
      await assertCurrent(userId, c, check);
      const { adapter, input } = await brokerContext(userId, c);
      await assertCurrent(userId, c, check);
      if (!(await marketSessionOpen(intent.request.market))) throw fail("Exchange is closed.", "MARKET_CLOSED");
      await assertCurrent(userId, c, check);
      assertDispatchWindow(deadline, now());
      dispatchStarted = true;
      const result = await adapter.dispatchLive(userId, "place_order", { ...intent, clientOrderId: intent.id, timeInForce: "DAY", dispatchDeadlineMs: deadline }, input,
        issuePermit({ accountId: c.accountId, action: "place_order", intentId: intent.id }));
      const state = orderState(result.order);
      await run((db) => db.$transaction(async (tx) => {
        await tx.brokerOrder.update({ where: { id: common.id }, data: { brokerOrderId: brokerId(result.order), status: state, submittedAt: new Date(now()), lastUpdatedAt: new Date(now()) } });
        await tx.executionIntent.update({ where: { id: intent.id }, data: { state, request: { ...intent.request, brokerOrderId: brokerId(result.order) }, filledQuantity: filled(result.order) } });
      }));
      await event(userId, "ORDER_SUBMITTED", "Broker order submitted; fills and protection require reconciliation.", "INFO", { state }, intent.id);
      if (!ACCEPTED.has(state)) await suspend(userId, `Broker submission is ${state}; reconciliation required.`, "ORDER_UNCERTAIN");
      return result;
    } catch (error) {
      if (!dispatchStarted || error.definitelyUnsent === true) {
        await run(db => db.$transaction(async tx => {
          await tx.executionIntent.update({ where: { id: intent.id }, data: { state: "CANCELLED", reservedNotional: 0 } });
          await tx.brokerOrder.update({ where: { id: common.id }, data: { status: "CANCELLED" } });
        }));
        throw error;
      }
      await run((db) => db.executionIntent.update({ where: { id: intent.id }, data: { state: "UNKNOWN" } }));
      await suspend(userId, "Live submission outcome is uncertain; automatic retry is prohibited.", "ORDER_UNCERTAIN");
      throw fail("Live submission outcome is uncertain. Reconcile before taking further action.", "UNCERTAIN_SUBMISSION");
    }
  }
  async function dispatch(userId, intentId, options) {
    try { return await dispatchInternal(userId, intentId, options); }
    catch (error) {
      if (!["MARKET_CLOSED", "STALE_SIGNAL", "HUMAN_AUTHORIZATION_REQUIRED", "DUPLICATE_ORDER"].includes(error.code)) {
        const c = await control(userId);
        if (c?.status === "ACTIVE") await suspend(userId, error.message, error.code || "EXECUTION_BLOCKED");
      }
      throw error;
    }
  }
  async function paperRisk(userId, approval) {
    const c = await control(userId); if (!c) return; // Legacy paper policy remains supported.
    if (c.mode !== "PAPER_AUTONOMOUS" || c.status !== "ACTIVE") throw fail("Paper automation is disabled by the operator control.");
    if (Number(approval.confidence || 0) < c.policy.minConfidence) throw fail("Paper signal confidence is below its approved policy.");
    if (approval.createdAt && now() - new Date(approval.createdAt).getTime() > c.policy.maxSignalAgeMs) throw fail("Paper decision expired.", "STALE_SIGNAL");
    const snapshot = await reconcile(userId); const quote = await quoteFor(userId, c, approval.symbol);
    const order = { symbol: approval.symbol, side: approval.side, quantity: Number(approval.quantity), limitPrice: Number(quote.ask),
      stopPrice: Number(approval.stopLoss), targetPrice: Number(approval.takeProfit), strategyVersionId: approval.raw?.strategyVersionId,
      orderType: "LIMIT", market: approval.symbol.endsWith(".SI") ? "SG" : "US" };
    const today = new Date(now()); today.setUTCHours(0, 0, 0, 0);
    const dailyOrders = (await run((db) => db.paperTrade.findMany({ where: { userId, side: "BUY", filledAt: { gte: today } } }))).map((trade) => ({ reservedNotional: trade.quantity * trade.fillPrice }));
    const decision = riskDecision({ policy: c.policy, order, snapshot, quote, marketOpen: await marketSessionOpen(order.market),
      approvedStrategy: await getApprovedStrategy(userId, order.strategyVersionId), dailyOrders, now: now() });
    await event(userId, "PAPER_RISK_ALLOWED", "Approved strategy passed deterministic entry limits.", "INFO", { decision, quote, symbol: approval.symbol, quantity: approval.quantity });
    return decision;
  }
  async function allocatePaper(userId, approval) {
    const c = await control(userId); if (!c) return approval;
    if (c.mode !== "PAPER_AUTONOMOUS" || c.status !== "ACTIVE") return null;
    if (approval.side !== "BUY") return approval;
    const s = await reconcile(userId); const q = await quoteFor(userId, c, approval.symbol);
    const price = Number(q.ask); const lot = Number(q.lotSize); const stop = Number(approval.stopLoss);
    const held = s.positions.find((p) => p.symbol === approval.symbol);
    const gross = s.positions.reduce((sum, p) => sum + Math.abs(Number(p.marketValue)), 0);
    const settings = await readUserSetting(userId, "execution_settings", {});
    const capital = Math.min(s.cash, s.buyingPower, c.policy.maxOrderNotional, Number(settings.max_trade_size_for_auto_execution || c.policy.maxOrderNotional), c.policy.maxPositionNotional - Number(held?.marketValue || 0), s.equity * c.policy.maxGrossExposurePct / 100 - gross);
    const riskQty = price > stop ? s.equity * c.policy.maxRiskPerTradePct / 100 / (price - stop) : 0;
    const qty = Math.floor(Math.min(Number(approval.quantity), capital / price, riskQty) / lot) * lot;
    if (!Number.isFinite(qty) || qty <= 0) return null;
    if (qty === Number(approval.quantity)) return approval;
    const raw = { ...approval.raw, allocation: { proposedQuantity: approval.quantity, allocatedQuantity: qty, reason: "Available capital, position/portfolio exposure, order cap and stop-risk limits.", at: new Date(now()).toISOString() } };
    const changed = await run((db) => db.approvalRequest.updateMany({ where: { id: approval.id, userId, status: approval.status, quantity: approval.quantity }, data: { quantity: qty, raw } }));
    if (changed.count !== 1) return null;
    return { ...approval, quantity: qty, raw };
  }
  async function shouldRunPaper(userId) { const c = await control(userId); return !c || (c.mode === "PAPER_AUTONOMOUS" && c.status === "ACTIVE"); }
  async function getStrategyPortfolio(userId) {
    const c = await control(userId); if (!c || c.mode === "PAPER_AUTONOMOUS") return getPortfolioForUser(userId);
    const s = await reconcile(userId);
    return { ledgerState: { cash: s.cash, equity: s.equity, positions: Object.fromEntries(s.positions.map((p) => [p.symbol, { ...p, last_price: p.quantity ? p.marketValue / p.quantity : 0 }])) } };
  }
  async function status(userId) {
    const c = await control(userId);
    const [intents, events, fills] = await Promise.all([
      run((db) => db.executionIntent.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100 })),
      run((db) => db.executionEvent.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50 })),
      run((db) => db.brokerFill.findMany({ where: { userId, brokerOrder: { mode: { in: ["LIVE_SUPERVISED", "LIVE_AUTONOMOUS"] } } }, orderBy: { filledAt: "desc" }, take: 50 })),
    ]);
    return { control: c, intents, events, fills, deploymentLiveEnabled: env.LIVE_TRADING_ENABLED === "true", processStartedAt: new Date(bootAt).toISOString(),
      activationRequired: !c || c.status !== "ACTIVE", policyHash: c ? policyHash(c.policy) : null };
  }
  return { configure, activate, stop, reconcile, dispatch, prepare, status, suspend, shouldRunPaper, paperRisk, getStrategyPortfolio,
    syncIntents, event, control, brokerContext, assertCurrent, quoteFor, allocatePaper, reserveMutation, queueExit };
}
module.exports = { createExecutionController, ACTIVE_STATES, orderState, brokerId, filled, remark };
