import prisma from "../config/db.js";
import { Prisma } from "../generated/prisma/index.js";

export interface VectorUpdate {
    chunkId: string;
    embedding: number[];
}

export interface RetrievedChunk {
    id: string;
    documentId: string;
    fileName?: string;
    chunkIndex: number;
    content: string;
    similarity: number;
}

export const saveEmbeddings = async (
    updates: VectorUpdate[]
): Promise<void> => {
    if (updates.length === 0) {
        return;
    }

    // Process in batches of 500 to stay well within PostgreSQL query parameter limits
    const BATCH_SIZE = 500;
    for (let i = 0; i < updates.length; i += BATCH_SIZE) {
        const batch = updates.slice(i, i + BATCH_SIZE);
        const valueTuples = batch.map(
            ({ chunkId, embedding }) =>
                Prisma.sql`(${chunkId}::text, ${`[${embedding.join(",")}]`}::vector)`
        );

        await prisma.$executeRaw`
            UPDATE "DocumentChunk" AS dc
            SET
                "embedding" = v.embedding,
                "embeddingStatus" = 'COMPLETED'::"DocumentEmbeddingStatus",
                "updatedAt" = CURRENT_TIMESTAMP
            FROM (VALUES ${Prisma.join(valueTuples)}) AS v(id, embedding)
            WHERE dc.id = v.id;
        `;
    }
};

export const searchHybridChunks = async (
    query: string,
    queryEmbedding: number[],
    limit = 5,
    tenantId: string,
    documentIds?: string[],
    rrfK = 60
): Promise<RetrievedChunk[]> => {
    const vector = `[${queryEmbedding.join(",")}]`;
    const candidateLimit = limit * 4;

    if (documentIds && documentIds.length > 0) {
        return prisma.$queryRaw<RetrievedChunk[]>`
            WITH vector_search AS (
                SELECT
                    dc.id,
                    dc."documentId",
                    d."fileName",
                    dc."chunkIndex",
                    dc.content,
                    ROW_NUMBER() OVER (ORDER BY dc.embedding <=> ${vector}::vector) AS dense_rank
                FROM "DocumentChunk" dc
                JOIN "Document" d ON d.id = dc."documentId"
                WHERE
                    dc."tenantId" = ${tenantId}
                    AND d."deletedAt" IS NULL
                    AND d.status = 'READY'
                    AND dc."documentId" = ANY(${documentIds}::text[])
                    AND dc.embedding IS NOT NULL
                ORDER BY dc.embedding <=> ${vector}::vector
                LIMIT ${candidateLimit}
            ),
            text_search AS (
                SELECT
                    dc.id,
                    dc."documentId",
                    d."fileName",
                    dc."chunkIndex",
                    dc.content,
                    ROW_NUMBER() OVER (
                        ORDER BY ts_rank_cd(to_tsvector('english', dc.content), websearch_to_tsquery('english', ${query})) DESC
                    ) AS text_rank
                FROM "DocumentChunk" dc
                JOIN "Document" d ON d.id = dc."documentId"
                WHERE
                    dc."tenantId" = ${tenantId}
                    AND d."deletedAt" IS NULL
                    AND d.status = 'READY'
                    AND dc."documentId" = ANY(${documentIds}::text[])
                    AND to_tsvector('english', dc.content) @@ websearch_to_tsquery('english', ${query})
                ORDER BY ts_rank_cd(to_tsvector('english', dc.content), websearch_to_tsquery('english', ${query})) DESC
                LIMIT ${candidateLimit}
            )
            SELECT
                COALESCE(v.id, t.id) AS id,
                COALESCE(v."documentId", t."documentId") AS "documentId",
                COALESCE(v."fileName", t."fileName") AS "fileName",
                COALESCE(v."chunkIndex", t."chunkIndex") AS "chunkIndex",
                COALESCE(v.content, t.content) AS content,
                ROUND(
                    (
                        (
                            COALESCE(1.0 / (${rrfK} + v.dense_rank), 0.0) +
                            COALESCE(1.0 / (${rrfK} + t.text_rank), 0.0)
                        ) / (2.0 / (${rrfK} + 1))
                    )::numeric,
                    4
                )::double precision AS similarity
            FROM vector_search v
            FULL OUTER JOIN text_search t ON v.id = t.id
            ORDER BY similarity DESC
            LIMIT ${limit};
        `;
    }

    return prisma.$queryRaw<RetrievedChunk[]>`
        WITH vector_search AS (
            SELECT
                dc.id,
                dc."documentId",
                d."fileName",
                dc."chunkIndex",
                dc.content,
                ROW_NUMBER() OVER (ORDER BY dc.embedding <=> ${vector}::vector) AS dense_rank
            FROM "DocumentChunk" dc
            JOIN "Document" d ON d.id = dc."documentId"
            WHERE
                dc."tenantId" = ${tenantId}
                AND d."deletedAt" IS NULL
                AND d.status = 'READY'
                AND dc.embedding IS NOT NULL
            ORDER BY dc.embedding <=> ${vector}::vector
            LIMIT ${candidateLimit}
        ),
        text_search AS (
            SELECT
                dc.id,
                dc."documentId",
                d."fileName",
                dc."chunkIndex",
                dc.content,
                ROW_NUMBER() OVER (
                    ORDER BY ts_rank_cd(to_tsvector('english', dc.content), websearch_to_tsquery('english', ${query})) DESC
                ) AS text_rank
            FROM "DocumentChunk" dc
            JOIN "Document" d ON d.id = dc."documentId"
            WHERE
                dc."tenantId" = ${tenantId}
                AND d."deletedAt" IS NULL
                AND d.status = 'READY'
                AND to_tsvector('english', dc.content) @@ websearch_to_tsquery('english', ${query})
            ORDER BY ts_rank_cd(to_tsvector('english', dc.content), websearch_to_tsquery('english', ${query})) DESC
            LIMIT ${candidateLimit}
        )
        SELECT
            COALESCE(v.id, t.id) AS id,
            COALESCE(v."documentId", t."documentId") AS "documentId",
            COALESCE(v."fileName", t."fileName") AS "fileName",
            COALESCE(v."chunkIndex", t."chunkIndex") AS "chunkIndex",
            COALESCE(v.content, t.content) AS content,
            ROUND(
                (
                    (
                        COALESCE(1.0 / (${rrfK} + v.dense_rank), 0.0) +
                        COALESCE(1.0 / (${rrfK} + t.text_rank), 0.0)
                    ) / (2.0 / (${rrfK} + 1))
                )::numeric,
                4
            )::double precision AS similarity
        FROM vector_search v
        FULL OUTER JOIN text_search t ON v.id = t.id
        ORDER BY similarity DESC
        LIMIT ${limit};
    `;
};

export const searchSimilarChunks = async (
    queryEmbedding: number[],
    limit = 5,
    tenantId: string,
    documentIds?: string[],
): Promise<RetrievedChunk[]> => {
    const vector = `[${queryEmbedding.join(",")}]`;

    if (documentIds && documentIds.length > 0) {
        return prisma.$queryRaw<RetrievedChunk[]>`
            SELECT
                dc.id,
                dc."documentId",
                d."fileName",
                dc."chunkIndex",
                dc.content,
                1 - (dc.embedding <=> ${vector}::vector) AS similarity
            FROM "DocumentChunk" dc
            JOIN "Document" d
                ON d.id = dc."documentId"
            WHERE
                dc."tenantId" = ${tenantId}
                AND d."deletedAt" IS NULL
                AND d.status = 'READY'
                AND dc."documentId" = ANY(${documentIds}::text[])
                AND dc.embedding IS NOT NULL
            ORDER BY dc.embedding <=> ${vector}::vector
            LIMIT ${limit}
        `;
    }

    const results = await prisma.$queryRaw<RetrievedChunk[]>`
        SELECT
            dc.id,
            dc."documentId",
            d."fileName",
            dc."chunkIndex",
            dc.content,
            1 - (dc.embedding <=> ${vector}::vector) AS similarity
        FROM "DocumentChunk" dc
        JOIN "Document" d
            ON d.id = dc."documentId"
        WHERE
            dc."tenantId" = ${tenantId}
            AND d."deletedAt" IS NULL
            AND d.status = 'READY'
            AND dc.embedding IS NOT NULL
        ORDER BY dc.embedding <=> ${vector}::vector
        LIMIT ${limit}
    `;

    return results;
};


