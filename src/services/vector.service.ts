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

/**
 * Expands top retrieved chunks with adjacent chunks (chunkIndex +/- windowSize)
 * from the same tenant-owned READY documents so clauses, functions, or tables
 * split across chunk boundaries remain intact.
 */
export const expandNeighborChunks = async (
    chunks: RetrievedChunk[],
    tenantId: string,
    windowSize = 1,
    maxTotalChars = 16000
): Promise<RetrievedChunk[]> => {
    if (chunks.length === 0 || windowSize <= 0) {
        return chunks;
    }

    const existingMap = new Map<string, RetrievedChunk>();
    const docBestRank = new Map<string, number>();
    const missingPairs: Array<{ documentId: string; chunkIndex: number }> = [];
    const seenRequested = new Set<string>();

    chunks.forEach((chunk, rank) => {
        const key = `${chunk.documentId}:${chunk.chunkIndex}`;
        existingMap.set(key, chunk);
        seenRequested.add(key);

        if (!docBestRank.has(chunk.documentId)) {
            docBestRank.set(chunk.documentId, rank);
        }
    });

    for (const chunk of chunks) {
        for (let offset = -windowSize; offset <= windowSize; offset++) {
            const neighborIndex = chunk.chunkIndex + offset;
            if (neighborIndex < 0) continue;

            const key = `${chunk.documentId}:${neighborIndex}`;
            if (seenRequested.has(key)) continue;

            seenRequested.add(key);
            missingPairs.push({
                documentId: chunk.documentId,
                chunkIndex: neighborIndex,
            });
        }
    }

    if (missingPairs.length > 0) {
        const pairTuples = missingPairs.map(
            ({ documentId, chunkIndex }) =>
                Prisma.sql`(${documentId}::text, ${chunkIndex}::integer)`
        );

        const neighbors = await prisma.$queryRaw<Array<Omit<RetrievedChunk, "similarity">>>`
            SELECT
                dc.id,
                dc."documentId",
                d."fileName",
                dc."chunkIndex",
                dc.content
            FROM "DocumentChunk" dc
            JOIN "Document" d ON d.id = dc."documentId"
            WHERE
                dc."tenantId" = ${tenantId}
                AND d."deletedAt" IS NULL
                AND d.status = 'READY'
                AND (dc."documentId", dc."chunkIndex") IN (${Prisma.join(pairTuples)})
        `;

        for (const neighbor of neighbors) {
            const key = `${neighbor.documentId}:${neighbor.chunkIndex}`;
            existingMap.set(key, {
                ...neighbor,
                similarity: 0,
            });
        }
    }

    // Prioritize all original reranked hits first, then attach available neighbors within maxTotalChars
    const selectedKeys = new Set<string>();
    let totalChars = 0;

    for (const chunk of chunks) {
        const key = `${chunk.documentId}:${chunk.chunkIndex}`;
        selectedKeys.add(key);
        totalChars += chunk.content.length;
    }

    for (const chunk of chunks) {
        for (let offset = -windowSize; offset <= windowSize; offset++) {
            if (offset === 0) continue;
            const neighborIndex = chunk.chunkIndex + offset;
            if (neighborIndex < 0) continue;

            const key = `${chunk.documentId}:${neighborIndex}`;
            if (selectedKeys.has(key)) continue;

            const neighbor = existingMap.get(key);
            if (!neighbor) continue;

            if (totalChars + neighbor.content.length > maxTotalChars) {
                continue;
            }

            selectedKeys.add(key);
            totalChars += neighbor.content.length;
        }
    }

    const expanded = Array.from(selectedKeys)
        .map((key) => existingMap.get(key))
        .filter((c): c is RetrievedChunk => Boolean(c));

    // Order by document relevance first, then natural sequential chunk order
    expanded.sort((a, b) => {
        const rankA = docBestRank.get(a.documentId) ?? Number.MAX_SAFE_INTEGER;
        const rankB = docBestRank.get(b.documentId) ?? Number.MAX_SAFE_INTEGER;
        if (rankA !== rankB) return rankA - rankB;
        return a.chunkIndex - b.chunkIndex;
    });

    return expanded;
};


