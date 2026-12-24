const { executionPrice } = require("../../../services/executionQuote");
const ledgerRepository = require("../../../repositories/transactionLedgerRepository");
function createPaperExecutionService({
  appendOutput,
  appendPaperExecution,
  ensureLedgerInitialized,
  getPortfolioForUser,
  getQuote = null,
  getProcessFailureMessage,
  getPythonPath,
  parseJsonOutput,
  paperExecutionPath,
  prisma,
  pythonEngineDir,
  rebuildCaches,
  requireUserId,
  spawn,
  memoryIngestionService = null,
}) {
  function runPaperOrder(order, userId) {
    return new Promise(async (resolve, reject) => {
      try {
        const ownerId = requireUserId(userId);
        const control = await prisma.run(db => db.executionControl.findUnique({ where: { userId: ownerId } }));
        const governed = control?.mode === "PAPER_AUTONOMOUS";
        const executionGeneration = governed ? control.generation : undefined;
        if (governed && String(order.side || "BUY").toUpperCase() === "BUY" && control.status !== "ACTIVE") throw new Error("Paper entries are stopped by the execution controller.");
        if (getQuote) {
          const currentPrice = executionPrice(await getQuote(ownerId, order.symbol), governed ? { maxAgeMs: control.policy.maxQuoteAgeMs } : {});
          if (Number(order.validated_price) > 0 && Math.abs(currentPrice / Number(order.validated_price) - 1) > 0.01) throw new Error("Price moved more than 1% since validation; revalidate the order.");
          if (order.max_notional != null && currentPrice * Number(order.quantity) > Number(order.max_notional)) {
            throw new Error("Fresh quote exceeds the automated trade notional limit.");
          }
          order = { ...order, current_price: currentPrice };
        }
        const [portfolio, paperTrades] = await Promise.all([
          getPortfolioForUser(ownerId),
          prisma.run((db) =>
            db.paperTrade.findMany({
              // Python needs only this approval for duplicate detection. Never
              // send raw prior results: they contain earlier trade histories.
              where: { userId: ownerId, approvalRequestId: order.approval_request_id || "__none__" },
              take: 1,
              select: { id: true, approvalRequestId: true, symbol: true, side: true, quantity: true, fillPrice: true, fee: true },
            })
          ),
        ]);
        if (governed && String(order.side || "BUY").toUpperCase() === "BUY") {
          const latest = await prisma.run(db => db.executionControl.findUnique({ where: { userId: ownerId } }));
          if (!latest || latest.status !== "ACTIVE" || latest.generation !== executionGeneration) throw new Error("Paper entries were stopped or superseded during validation.");
        }
        const child = spawn(
          getPythonPath(),
          [
            paperExecutionPath,
            "--user-id",
            ownerId,
            "--input-stdin",
          ],
          {
            cwd: pythonEngineDir,
            stdio: ["pipe", "pipe", "pipe"],
          }
        );
        let stdout = "";
        let stderr = "";

        child.stdout.on("data", (chunk) => {
          stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk) => {
          stderr = appendOutput(stderr, chunk);
        });
        child.on("error", reject);
        child.stdin.on("error", reject);
        const { equity_history: _history, ...state } = portfolio.ledgerState || {};
        child.stdin.end(JSON.stringify({ order, portfolio: state, paper_trades: { trades: paperTrades.map((trade) => ({
          ...trade, approval_request_id: trade.approvalRequestId, fill_price: trade.fillPrice,
        })) } }));
        child.on("close", (code) => {
          if (code !== 0) {
            const error = new Error(
              getProcessFailureMessage("Paper execution failed", stderr)
            );
            error.details = { code, stdout, stderr };
            reject(error);
            return;
          }

          try {
            resolve({ ...parseJsonOutput(stdout), ...(executionGeneration == null ? {} : { executionGeneration }) });
          } catch (error) {
            error.details = { stdout, stderr };
            reject(error);
          }
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  async function persistPaperExecutionResult(
    userId,
    approvalRequestId,
    paperResult,
    approvalUpdates = {},
    decisionNote = null
  ) {
    const ownerId = requireUserId(userId);
    const trade = paperResult?.trade;

    if (!paperResult?.filled || !trade) {
      throw new Error("Paper execution result does not contain a filled trade.");
    }

    return prisma.run((db) =>
      db.$transaction(async (transaction) => {
        await ledgerRepository.lockUserChain(transaction, ownerId);
        const approval = await transaction.approvalRequest.findFirst({
          where: { id: approvalRequestId, userId: ownerId },
        });

        if (!approval) {
          const error = new Error("Approval request not found.");
          error.statusCode = 404;
          throw error;
        }

        if (approval.status === "EXECUTED") {
          const error = new Error("Approval request has already been executed.");
          error.statusCode = 409;
          throw error;
        }

        if (approval.status !== "APPROVED") {
          const error = new Error("Approval request must be APPROVED before paper execution.");
          error.statusCode = 409;
          throw error;
        }
        if (String(trade.side).toUpperCase() === "BUY") {
          // Serialize the final paper fill against emergency stop, including a
          // stop followed by reactivation while Python was computing the fill.
          await transaction.$queryRaw`SELECT "userId" FROM "ExecutionControl" WHERE "userId" = ${ownerId} FOR UPDATE`;
          const control = await transaction.executionControl.findUnique({ where: { userId: ownerId } });
          if ((control?.mode === "PAPER_AUTONOMOUS" || paperResult.executionGeneration != null) &&
              (!control || control.mode !== "PAPER_AUTONOMOUS" || control.status !== "ACTIVE" || control.generation !== paperResult.executionGeneration)) {
            const error = new Error("Paper execution was stopped or superseded before ledger commit.");
            error.code = "ACTIVATION_CHANGED"; error.statusCode = 409; throw error;
          }
        }

        const cached = await transaction.portfolioState.findFirst({
          where: { userId: ownerId },
          orderBy: { updatedAt: "desc" },
        });
        await ensureLedgerInitialized(transaction, ownerId, cached?.stateJson);

        const paperTrade = await transaction.paperTrade.upsert({
          where: {
            userId_approvalRequestId: {
              userId: ownerId,
              approvalRequestId,
            },
          },
          update: {
            raw: paperResult,
          },
          create: {
            userId: ownerId,
            approvalRequestId,
            symbol: trade.symbol,
            side: trade.side,
            orderType: trade.order_type || trade.orderType || "MARKET",
            quantity: Number(trade.quantity),
            requestedPrice: trade.requested_price ?? trade.requestedPrice ?? null,
            fillPrice: Number(trade.fill_price ?? trade.fillPrice),
            fee: Number(trade.fee || 0),
            slippageBps: trade.slippage_bps ?? trade.slippageBps ?? null,
            status: "FILLED",
            filledAt: trade.filled_at ? new Date(trade.filled_at) : new Date(),
            raw: paperResult,
          },
        });

        const symbol = String(trade.symbol || "").toUpperCase();
        const beforePosition = cached?.stateJson?.positions?.[symbol];
        const beforeQuantity = Number(beforePosition?.quantity || 0);
        const beforeRealizedPnl = Number(cached?.stateJson?.realized_pnl || 0);
        await appendPaperExecution(transaction, ownerId, {
          trade: { ...trade, stop_loss: approval.stopLoss, take_profit: approval.takeProfit, strategyVersionId: approval.raw?.strategyVersionId },
          executionId: paperTrade.id,
          orderId: approvalRequestId,
          approvalId: approvalRequestId,
        });
        const strategyVersionId =
          approval.raw?.strategyVersionId ||
          approval.raw?.active_strategy_config?.strategyVersionId ||
          null;
        const matrixCellId =
          approval.raw?.matrixCellId ||
          approval.raw?.matrix_cell_id ||
          approval.raw?.active_strategy_config?.matrixCellId ||
          null;
        const brokerFillIds = Array.isArray(approvalUpdates.raw?.broker_fill_ids)
          ? approvalUpdates.raw.broker_fill_ids.filter(Boolean).slice(0, 20)
          : [];
        const rebuilt = await rebuildCaches(transaction, ownerId, cached?.stateJson, {
          trigger: "INTERNAL_PAPER_FILL",
          fillId: brokerFillIds[0] || paperTrade.id,
          tradeId: paperTrade.id,
          orderId: approvalRequestId,
          approvalId: approvalRequestId,
          strategyVersionId,
          matrixCellId,
          observedAfter: paperTrade.id,
          auditCritical: true,
          forceMemory: true,
        });
        if (memoryIngestionService) {
          const { internalPaperExecutionEvents, portfolioAllocationChangedEvent, portfolioOutcomeEvent } = require("../../memory/services/memoryEvents");
          const afterQuantity = Number(rebuilt.ledgerState?.positions?.[symbol]?.quantity || 0);
          const outcomeContext = {
            beforeState: cached?.stateJson || {},
            observedAfter: brokerFillIds.length ? "BROKER_FILL" : "INTERNAL_PAPER_FILL",
            associatedDecisionId: approvalRequestId,
            observationWindow: "IMMEDIATE_POST_FILL",
            orderId: approvalUpdates.raw?.broker_order_id || approvalRequestId,
            fillId: brokerFillIds[0] || paperTrade.id,
            fillIds: brokerFillIds,
            tradeId: paperTrade.id,
            approvalId: approvalRequestId,
            symbol,
            beforeQuantity,
            afterQuantity,
          };
          await memoryIngestionService.recordEvents(
            [
              ...internalPaperExecutionEvents(paperTrade, {
                beforeQuantity,
                afterQuantity,
                realizedPnlDelta: Number(rebuilt.ledgerState?.realized_pnl || 0) - beforeRealizedPnl,
                snapshotId: rebuilt.snapshot?.id,
                strategyVersionId,
                matrixCellId,
              }),
              portfolioAllocationChangedEvent(rebuilt.snapshot, outcomeContext),
              portfolioOutcomeEvent(rebuilt.snapshot, outcomeContext),
            ],
            { transaction, critical: true }
          );
        }

        const raw =
          approval.raw && typeof approval.raw === "object" ? approval.raw : {};
        const updated = await transaction.approvalRequest.update({
          where: { id: approval.id },
          data: {
            ...approvalUpdates,
            status: "EXECUTED",
            decidedAt: new Date(),
            decisionNote: decisionNote || approval.decisionNote || null,
            raw: {
              ...raw,
              ...(approvalUpdates.raw || {}),
              paper_trade_id: paperTrade.id,
              paper_execution: paperResult,
            },
          },
        });

        return {
          ...updated,
          paper_trade: paperTrade,
          paper_execution: paperResult,
        };
      })
    );
  }

  return {
    persistPaperExecutionResult,
    runPaperOrder,
  };
}

module.exports = createPaperExecutionService;
