import prisma from "../config/db.js";

export interface VectorUpdate {
    chunkId: string;
    embedding: number[];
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