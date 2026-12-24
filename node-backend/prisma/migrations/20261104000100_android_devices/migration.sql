-- CreateTable
CREATE TABLE "MobileDevice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "pushToken" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "preferences" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MobileDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MobilePushDelivery" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "ticketId" TEXT,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MobilePushDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MobileDevice_pushToken_key" ON "MobileDevice"("pushToken");

-- CreateIndex
CREATE INDEX "MobileDevice_sessionId_idx" ON "MobileDevice"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "MobileDevice_userId_installationId_key" ON "MobileDevice"("userId", "installationId");

-- CreateIndex
CREATE INDEX "MobilePushDelivery_status_nextAttemptAt_idx" ON "MobilePushDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "MobilePushDelivery_deviceId_alertId_key" ON "MobilePushDelivery"("deviceId", "alertId");

-- AddForeignKey
ALTER TABLE "MobileDevice" ADD CONSTRAINT "MobileDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MobilePushDelivery" ADD CONSTRAINT "MobilePushDelivery_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "MobileDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

