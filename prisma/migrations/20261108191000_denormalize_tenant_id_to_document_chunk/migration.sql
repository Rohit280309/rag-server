-- Step 1: Add tenantId column as nullable initially
ALTER TABLE "DocumentChunk" ADD COLUMN "tenantId" TEXT;

-- Step 2: Backfill tenantId from Document table for any existing chunks
UPDATE "DocumentChunk" AS dc
SET "tenantId" = d."tenantId"
FROM "Document" AS d
WHERE dc."documentId" = d."id";

-- Step 3: Enforce NOT NULL constraint
ALTER TABLE "DocumentChunk" ALTER COLUMN "tenantId" SET NOT NULL;

-- Step 4: Create indexes for fast tenant-scoped vector and full-text searches
CREATE INDEX "DocumentChunk_tenantId_idx" ON "DocumentChunk"("tenantId");
CREATE INDEX "DocumentChunk_tenantId_documentId_idx" ON "DocumentChunk"("tenantId", "documentId");

