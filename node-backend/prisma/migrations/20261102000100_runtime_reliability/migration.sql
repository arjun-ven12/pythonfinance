CREATE TABLE "RuntimeLease" (
  "key" TEXT PRIMARY KEY,
  "owner" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "RuntimeLease_expiresAt_idx" ON "RuntimeLease"("expiresAt");
ALTER TABLE "BrokerOrder" ADD COLUMN "activeApprovalKey" TEXT;
CREATE UNIQUE INDEX "BrokerOrder_activeApprovalKey_key" ON "BrokerOrder"("activeApprovalKey");
