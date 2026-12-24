-- CreateEnum
CREATE TYPE "SubscriptionState" AS ENUM ('ACTIVE', 'TRIALING', 'PAST_DUE', 'CANCELLED', 'EXPIRED');

-- CreateTable
CREATE TABLE "SubscriptionPlan" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "limits" JSONB NOT NULL,

    CONSTRAINT "SubscriptionPlan_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "PlatformFeature" (
    "key" TEXT NOT NULL,
    "available" BOOLEAN NOT NULL,

    CONSTRAINT "PlatformFeature_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "PlanEntitlement" (
    "planKey" TEXT NOT NULL,
    "featureKey" TEXT NOT NULL,

    CONSTRAINT "PlanEntitlement_pkey" PRIMARY KEY ("planKey","featureKey")
);

-- CreateTable
CREATE TABLE "UserSubscription" (
    "userId" TEXT NOT NULL,
    "planKey" TEXT NOT NULL,
    "state" "SubscriptionState" NOT NULL,
    "interval" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "revision" BIGINT NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "cancelAtEnd" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserSubscription_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "BillingEvent" (
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "disposition" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingEvent_pkey" PRIMARY KEY ("provider","eventId")
);

-- CreateTable
CREATE TABLE "UserFeatureOverride" (
    "userId" TEXT NOT NULL,
    "featureKey" TEXT NOT NULL,
    "allowed" BOOLEAN NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "UserFeatureOverride_pkey" PRIMARY KEY ("userId","featureKey")
);

-- CreateTable
CREATE TABLE "SubscriptionAudit" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageReservation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "state" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnboardingProfile" (
    "userId" TEXT NOT NULL,
    "answers" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnboardingProfile_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserSubscription_provider_subscriptionId_key" ON "UserSubscription"("provider", "subscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "UserSubscription_provider_customerId_key" ON "UserSubscription"("provider", "customerId");

-- CreateIndex
CREATE INDEX "BillingEvent_userId_receivedAt_idx" ON "BillingEvent"("userId", "receivedAt");

-- CreateIndex
CREATE INDEX "SubscriptionAudit_createdAt_idx" ON "SubscriptionAudit"("createdAt");

-- CreateIndex
CREATE INDEX "UsageReservation_userId_bucket_periodStart_state_idx" ON "UsageReservation"("userId", "bucket", "periodStart", "state");

-- CreateIndex
CREATE INDEX "UsageReservation_userId_bucket_state_expiresAt_idx" ON "UsageReservation"("userId", "bucket", "state", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "UsageReservation_userId_bucket_requestKey_key" ON "UsageReservation"("userId", "bucket", "requestKey");

-- AddForeignKey
ALTER TABLE "PlanEntitlement" ADD CONSTRAINT "PlanEntitlement_planKey_fkey" FOREIGN KEY ("planKey") REFERENCES "SubscriptionPlan"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanEntitlement" ADD CONSTRAINT "PlanEntitlement_featureKey_fkey" FOREIGN KEY ("featureKey") REFERENCES "PlatformFeature"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserSubscription" ADD CONSTRAINT "UserSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserSubscription" ADD CONSTRAINT "UserSubscription_planKey_fkey" FOREIGN KEY ("planKey") REFERENCES "SubscriptionPlan"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserFeatureOverride" ADD CONSTRAINT "UserFeatureOverride_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserFeatureOverride" ADD CONSTRAINT "UserFeatureOverride_featureKey_fkey" FOREIGN KEY ("featureKey") REFERENCES "PlatformFeature"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageReservation" ADD CONSTRAINT "UsageReservation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnboardingProfile" ADD CONSTRAINT "OnboardingProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


INSERT INTO "SubscriptionPlan" ("key", "name", "limits") VALUES
('free', 'Free', '{"savedStrategies":5,"backtests":30,"concurrentBacktests":1,"monteCarloPaths":100,"virtualPortfolios":1,"aiRequests":20,"customAlerts":5}'),
('pro', 'Pro', '{"savedStrategies":100,"backtests":1000,"concurrentBacktests":5,"monteCarloPaths":10000,"virtualPortfolios":10,"aiRequests":500,"customAlerts":50}');

INSERT INTO "PlatformFeature" ("key", "available") VALUES
('strategy.studio', true),
('strategy.copilot', true),
('strategy.library', true),
('backtest.standard', true),
('research.monte_carlo', true),
('market.explorer', true),
('market.scanner', true),
('market.ai', true),
('portfolio.dashboard', true),
('portfolio.risk', true),
('trading.paper', true),
('trading.monitoring', true),
('market.data', true),
('strategy.versioning', true),
('strategy.advanced', true),
('strategy.programmable', false),
('strategy.optimisation', true),
('backtest.advanced', true),
('backtest.walk_forward', true),
('research.monte_carlo_advanced', true),
('research.stress_testing', true),
('research.regime', true),
('research.factors', false),
('research.workspace', true),
('research.fundamentals', false),
('research.intelligence', false),
('research.derivatives', false),
('portfolio.optimisation', false),
('portfolio.construction', true),
('portfolio.multi_strategy', true),
('portfolio.multiple', false),
('portfolio.rebalancing', false),
('integrations.broker', false),
('trading.automation', false),
('integrations.api', false),
('trading.live', false),
('account.export', true);

INSERT INTO "PlanEntitlement" ("planKey", "featureKey") VALUES
('free', 'strategy.studio'),
('free', 'strategy.copilot'),
('free', 'strategy.library'),
('free', 'backtest.standard'),
('free', 'research.monte_carlo'),
('free', 'market.explorer'),
('free', 'market.scanner'),
('free', 'market.ai'),
('free', 'portfolio.dashboard'),
('free', 'portfolio.risk'),
('free', 'trading.paper'),
('free', 'trading.monitoring'),
('free', 'market.data'),
('pro', 'strategy.versioning'),
('pro', 'strategy.advanced'),
('pro', 'strategy.programmable'),
('pro', 'strategy.optimisation'),
('pro', 'backtest.advanced'),
('pro', 'backtest.walk_forward'),
('pro', 'research.monte_carlo_advanced'),
('pro', 'research.stress_testing'),
('pro', 'research.regime'),
('pro', 'research.factors'),
('pro', 'research.workspace'),
('pro', 'research.fundamentals'),
('pro', 'research.intelligence'),
('pro', 'research.derivatives'),
('pro', 'portfolio.optimisation'),
('pro', 'portfolio.construction'),
('pro', 'portfolio.multi_strategy'),
('pro', 'portfolio.multiple'),
('pro', 'portfolio.rebalancing'),
('pro', 'integrations.broker'),
('pro', 'trading.automation'),
('pro', 'integrations.api'),
('pro', 'trading.live'),
('free', 'account.export');
