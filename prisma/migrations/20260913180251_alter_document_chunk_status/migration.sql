-- CreateEnum
CREATE TYPE "DocumentEmbeddingStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "embeddingStatus" "DocumentEmbeddingStatus" NOT NULL DEFAULT 'PENDING';
