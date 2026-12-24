-- Align legacy indexes/defaults with the checked-in Prisma schema.
-- The obsolete Alert uniqueness rule conflicts with lifecycle deduplication.
-- DropIndex
DROP INDEX "Alert_userId_category_symbol_severity_key";

-- AlterTable
ALTER TABLE "Alert" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "MarketDataSnapshot" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "MarketRegimeSnapshot" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "MatrixReplaySnapshot" ALTER COLUMN "replayConfigJson" DROP DEFAULT;

-- AlterTable
ALTER TABLE "PortfolioReconciliation" ALTER COLUMN "missingEvents" DROP DEFAULT,
ALTER COLUMN "status" DROP DEFAULT;

-- RenameIndex
ALTER INDEX "MarketDataSnapshot_userId_symbol_scope_rangeKey_timeframeKey_ke" RENAME TO "MarketDataSnapshot_userId_symbol_scope_rangeKey_timeframeKe_key";

-- RenameIndex
ALTER INDEX "MemoryEmbedding_embeddingProvider_embeddingModel_embeddingVersi" RENAME TO "MemoryEmbedding_embeddingProvider_embeddingModel_embeddingV_idx";

-- RenameIndex
ALTER INDEX "MemoryLink_memoryEventId_entityType_entityId_relationshipType_k" RENAME TO "MemoryLink_memoryEventId_entityType_entityId_relationshipTy_key";

