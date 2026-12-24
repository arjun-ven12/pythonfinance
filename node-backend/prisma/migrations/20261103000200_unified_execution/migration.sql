ALTER TYPE "BrokerExecutionMode" ADD VALUE IF NOT EXISTS 'LIVE_AUTONOMOUS';
ALTER TYPE "OrderType" ADD VALUE IF NOT EXISTS 'STOP';
ALTER TYPE "OrderType" ADD VALUE IF NOT EXISTS 'STOP_LIMIT';
ALTER TYPE "OrderType" ADD VALUE IF NOT EXISTS 'TRAILING_STOP';
CREATE TABLE "ExecutionControl" (
 "userId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "mode" TEXT NOT NULL DEFAULT 'PAPER_AUTONOMOUS', "status" TEXT NOT NULL DEFAULT 'DISABLED',
 "generation" INTEGER NOT NULL DEFAULT 0, "policy" JSONB NOT NULL, "authorization" JSONB,
 "accountId" TEXT, "currency" TEXT, "snapshot" JSONB, "lastReconciledAt" TIMESTAMP(3),
 "baselineEquity" DOUBLE PRECISION, "dayStartEquity" DOUBLE PRECISION, "equityDay" TEXT,
 "highWaterEquity" DOUBLE PRECISION, "lastError" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "ExecutionIntent" (
 "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "idempotencyKey" TEXT NOT NULL, "mode" TEXT NOT NULL, "accountId" TEXT NOT NULL,
 "symbol" TEXT NOT NULL, "side" "TradeSide" NOT NULL, "quantity" DOUBLE PRECISION NOT NULL,
 "orderType" TEXT NOT NULL, "limitPrice" DOUBLE PRECISION, "stopPrice" DOUBLE PRECISION, "targetPrice" DOUBLE PRECISION,
 "strategyVersionId" TEXT, "approvalId" TEXT, "orderId" TEXT, "parentIntentId" TEXT,
 "purpose" TEXT NOT NULL DEFAULT 'ENTRY', "state" TEXT NOT NULL DEFAULT 'PREPARED',
 "filledQuantity" DOUBLE PRECISION NOT NULL DEFAULT 0, "reservedNotional" DOUBLE PRECISION NOT NULL DEFAULT 0,
 "protectionState" TEXT NOT NULL DEFAULT 'NONE', "request" JSONB NOT NULL, "riskDecision" JSONB,
 "lastSyncedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "ExecutionIntent_userId_idempotencyKey_key" ON "ExecutionIntent"("userId", "idempotencyKey");
CREATE INDEX "ExecutionIntent_userId_state_idx" ON "ExecutionIntent"("userId", "state");
CREATE INDEX "ExecutionIntent_userId_accountId_createdAt_idx" ON "ExecutionIntent"("userId", "accountId", "createdAt");
CREATE INDEX "ExecutionIntent_parentIntentId_idx" ON "ExecutionIntent"("parentIntentId");
CREATE TABLE "ExecutionEvent" (
 "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "intentId" TEXT, "eventType" TEXT NOT NULL, "severity" TEXT NOT NULL DEFAULT 'INFO', "message" TEXT NOT NULL, "payload" JSONB,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ExecutionEvent_userId_createdAt_idx" ON "ExecutionEvent"("userId", "createdAt");
