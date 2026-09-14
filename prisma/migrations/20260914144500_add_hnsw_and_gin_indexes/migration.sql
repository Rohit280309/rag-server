-- Constrain embedding column to 768 dimensions (required for HNSW index)
ALTER TABLE "DocumentChunk" ALTER COLUMN "embedding" TYPE vector(768);

-- Create HNSW index for fast vector similarity search (cosine distance)
CREATE INDEX IF NOT EXISTS "DocumentChunk_embedding_hnsw_idx" 
ON "DocumentChunk" 
USING hnsw (embedding vector_cosine_ops)
WITH (m = 16, ef_construction = 64);

-- Create GIN index for fast full-text search (BM25 keyword search)
CREATE INDEX IF NOT EXISTS "DocumentChunk_content_tsv_idx" 
ON "DocumentChunk" 
USING gin (to_tsvector('english', "content"));
