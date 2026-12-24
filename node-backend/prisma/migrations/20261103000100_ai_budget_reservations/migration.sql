CREATE TABLE "AiBudgetReservation" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "featureType" TEXT NOT NULL,
  "day" TIMESTAMP(3) NOT NULL,
  "tokens" INTEGER NOT NULL,
  "costUsd" DECIMAL(18,8) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'RESERVED',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AiBudgetReservation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AiBudgetReservation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "AiBudgetReservation_userId_day_idx" ON "AiBudgetReservation"("userId", "day");
CREATE INDEX "AiBudgetReservation_status_expiresAt_idx" ON "AiBudgetReservation"("status", "expiresAt");
ALTER TABLE "AiInvocation" ADD COLUMN "budgetReservationId" TEXT;
CREATE INDEX "AiInvocation_budgetReservationId_idx" ON "AiInvocation"("budgetReservationId");
