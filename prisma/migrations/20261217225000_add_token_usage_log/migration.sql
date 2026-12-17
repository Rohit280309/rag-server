-- CreateEnum
CREATE TYPE "TokenOperation" AS ENUM ('EMBED_DOCUMENT', 'EMBED_QUERY', 'QUERY_REWRITE', 'CHAT_GENERATION');

-- CreateEnum
CREATE TYPE "CacheHitType" AS ENUM ('MISS', 'EXACT', 'SEMANTIC');

-- CreateTable
CREATE TABLE "TokenUsageLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chatId" TEXT,
    "documentId" TEXT,
    "messageId" TEXT,
    "operation" "TokenOperation" NOT NULL,
    "model" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "candidatesTokens" INTEGER NOT NULL DEFAULT 0,
    "thoughtsTokens" INTEGER NOT NULL DEFAULT 0,
    "cachedTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheHit" "CacheHitType" NOT NULL DEFAULT 'MISS',
    "estimatedCostUsd" DECIMAL(10,6) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TokenUsageLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TokenUsageLog_userId_createdAt_idx" ON "TokenUsageLog"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "TokenUsageLog_userId_operation_createdAt_idx" ON "TokenUsageLog"("userId", "operation", "createdAt");

-- CreateIndex
CREATE INDEX "TokenUsageLog_chatId_idx" ON "TokenUsageLog"("chatId");

-- CreateIndex
CREATE INDEX "TokenUsageLog_documentId_idx" ON "TokenUsageLog"("documentId");

-- AddForeignKey
ALTER TABLE "TokenUsageLog" ADD CONSTRAINT "TokenUsageLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
