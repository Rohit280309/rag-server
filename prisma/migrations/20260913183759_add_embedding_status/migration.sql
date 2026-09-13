-- AlterTable
ALTER TABLE "DocumentChunk" ADD COLUMN     "embeddingStatus" "DocumentEmbeddingStatus" NOT NULL DEFAULT 'PENDING';
