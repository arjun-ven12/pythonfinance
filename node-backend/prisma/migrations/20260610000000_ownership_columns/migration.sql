-- Bootstrap ownership columns even on an empty database. The following legacy
-- migration skips its ALTERs when there are no users yet, but uses the columns
-- outside that conditional. This additive migration also safely applies to
-- existing installations without rewriting an already-applied migration.
ALTER TABLE "Scan" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "Opportunity" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "ValidationSignal" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "StockUniverse" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "StrategyPerformance" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "StrategyComparison" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "StrategyParameterSweep" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "Playbook" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "PlaybookRun" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "PlaybookInsight" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "PlaybookSnapshot" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "PlaybookExport" ADD COLUMN IF NOT EXISTS "userId" TEXT;
