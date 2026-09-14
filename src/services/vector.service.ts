import prisma from "../config/db.js";

export interface VectorUpdate {
    chunkId: string;
    embedding: number[];
}

export interface RetrievedChunk {
    id: string;
    documentId: string;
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

    await prisma.$transaction(
        updates.map(({ chunkId, embedding }) => {
            const vector = `[${embedding.join(",")}]`;

            return prisma.$executeRaw`
                UPDATE "DocumentChunk"
                SET
                    "embedding" = ${vector}::vector,
                    "embeddingStatus" = 'COMPLETED'::"DocumentEmbeddingStatus"
                WHERE "id" = ${chunkId}
            `;
        })
    );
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
                dc."chunkIndex",
                dc.content,
                1 - (dc.embedding <=> ${vector}::vector) AS similarity
            FROM "DocumentChunk" dc
            JOIN "Document" d
                ON d.id = dc."documentId"
            WHERE
                d."tenantId" = ${tenantId}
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
            dc."chunkIndex",
            dc.content,
            1 - (dc.embedding <=> ${vector}::vector) AS similarity
        FROM "DocumentChunk" dc
        JOIN "Document" d
            ON d.id = dc."documentId"
        WHERE
            d."tenantId" = ${tenantId}
            AND dc.embedding IS NOT NULL
        ORDER BY dc.embedding <=> ${vector}::vector
        LIMIT ${limit}
    `;

    return results;
};


