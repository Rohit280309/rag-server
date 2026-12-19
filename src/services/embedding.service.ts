import prisma from "../config/db.js";
import { geminiClient } from "../config/gemini.js";
import { logger } from "../config/logger.js";
import { saveEmbeddings } from "./vector.service.js";
import { invalidateDocumentCache } from "./semanticCache.service.js";
import { estimateTokens, recordTokenUsage } from "./usage.service.js";
import { TokenOperation } from "../generated/prisma/index.js";

const EMBEDDING_MODEL = "gemini-embedding-001";
const EMBEDDING_DIMENSION = 768;
const EMBEDDING_BATCH_SIZE = 20; // 20 chunks (~20k chars / ~5k tokens)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type EmbeddingTaskType =
    | "RETRIEVAL_DOCUMENT"
    | "RETRIEVAL_QUERY"
    | "SEMANTIC_SIMILARITY"
    | "CLASSIFICATION"
    | "CLUSTERING";

export interface EmbeddingOptions {
    taskType?: EmbeddingTaskType;
    title?: string;
}

export interface EmbeddingInput {
    text: string;
}

const generateEmbeddingsWithUsage = async (
    inputs: EmbeddingInput[],
    options: EmbeddingOptions | EmbeddingTaskType = "RETRIEVAL_DOCUMENT"
): Promise<{ embeddings: number[][]; tokenCount: number }> => {
    if (inputs.length === 0) {
        return { embeddings: [], tokenCount: 0 };
    }

    const taskType: EmbeddingTaskType =
        typeof options === "string"
            ? options
            : options.taskType ?? "RETRIEVAL_DOCUMENT";
    const title = typeof options === "object" ? options.title : undefined;

    const config: {
        outputDimensionality: number;
        taskType: string;
        title?: string;
    } = {
        outputDimensionality: EMBEDDING_DIMENSION,
        taskType,
    };

    if (title && taskType === "RETRIEVAL_DOCUMENT") {
        config.title = title;
    }

    let response: any;
    const maxRetries = 4;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            response = await geminiClient.models.embedContent({
                model: EMBEDDING_MODEL,
                contents: inputs.map((input) => ({
                    parts: [{ text: input.text }],
                })),
                config,
            });
            break;
        } catch (error: any) {
            const isRateLimit =
                error?.status === 429 ||
                error?.code === 429 ||
                error?.message?.includes("429") ||
                error?.message?.includes("RESOURCE_EXHAUSTED") ||
                error?.status === 503;

            if (isRateLimit && attempt < maxRetries) {
                let waitMs = Math.min(3000 * Math.pow(2, attempt), 65000); // 3s, 6s, 12s, 24s
                if (typeof error?.message === "string" && error.message.includes("retry in")) {
                    const match = error.message.match(/retry in ([\d\.]+)s/);
                    if (match && match[1]) {
                        const parsedSec = Math.ceil(parseFloat(match[1]));
                        if (parsedSec > 0) {
                            waitMs = Math.min((parsedSec + 1) * 1000, 65000);
                        }
                    }
                }
                logger.warn(
                    `⏳ Gemini embedding rate limit (429/RESOURCE_EXHAUSTED) hit on attempt ${attempt + 1}/${maxRetries}. Backing off for ${(waitMs / 1000).toFixed(1)}s before retry...`
                );
                await sleep(waitMs);
                continue;
            }
            throw error;
        }
    }

    const embeddings = response.embeddings?.map(
        (embedding: any) => embedding.values ?? []
    );

    if (!embeddings || embeddings.length !== inputs.length) {
        throw new Error(
            `Embedding count mismatch. Expected ${inputs.length}, received ${embeddings?.length ?? 0}`
        );
    }

    for (const [index, embedding] of embeddings.entries()) {
        if (embedding.length !== EMBEDDING_DIMENSION) {
            throw new Error(
                `Invalid embedding dimension at index ${index}. ` +
                `Expected ${EMBEDDING_DIMENSION}, received ${embedding.length}`
            );
        }
    }

    return {
        embeddings,
        tokenCount: countEmbeddingBatchTokens(inputs, response),
    };
};

export const generateEmbeddings = async (
    inputs: EmbeddingInput[],
    options: EmbeddingOptions | EmbeddingTaskType = "RETRIEVAL_DOCUMENT"
): Promise<number[][]> => {
    const { embeddings } = await generateEmbeddingsWithUsage(inputs, options);
    return embeddings;
};

const countEmbeddingBatchTokens = (
    inputs: EmbeddingInput[],
    response: any
): number => {
    const statsTokens = (response?.embeddings ?? []).reduce(
        (sum: number, item: any) =>
            sum + (typeof item?.statistics?.tokenCount === "number" ? item.statistics.tokenCount : 0),
        0
    );
    if (statsTokens > 0) {
        return statsTokens;
    }
    return inputs.reduce((sum, input) => sum + estimateTokens(input.text), 0);
};

export interface QueryEmbeddingUsageContext {
    userId?: string | undefined;
    chatId?: string | undefined;
}

/**
 * Generates an embedding for a user query using taskType = "RETRIEVAL_QUERY".
 */
export const generateQueryEmbedding = async (
    query: string,
    usageContext?: QueryEmbeddingUsageContext
): Promise<number[]> => {
    const { embeddings, tokenCount } = await generateEmbeddingsWithUsage(
        [{ text: query }],
        "RETRIEVAL_QUERY"
    );
    const embedding = embeddings[0];

    if (!embedding) {
        throw new Error("Failed to generate query embedding");
    }

    if (usageContext?.userId) {
        void recordTokenUsage({
            userId: usageContext.userId,
            chatId: usageContext.chatId,
            operation: TokenOperation.EMBED_QUERY,
            model: EMBEDDING_MODEL,
            usage: {
                promptTokens: tokenCount,
                totalTokens: tokenCount,
            },
        });
    }

    return embedding;
};

/**
 * Processes embeddings for only PENDING chunks of a document in batches,
 * saves vectors into pgvector, and transitions document status to READY.
 */
export const processDocumentEmbeddings = async (
    documentId: string
): Promise<{ totalChunks: number; embeddedChunks: number }> => {
    // 1. Mark document embeddingStatus as PROCESSING and reset any previously FAILED chunks
    const docMeta = await prisma.document.update({
        where: { id: documentId },
        data: {
            status: "EMBEDDING",
            embeddingStatus: "PROCESSING",
        },
        select: {
            tenantId: true,
        },
    });

    await prisma.documentChunk.updateMany({
        where: {
            documentId,
            embeddingStatus: "FAILED",
        },
        data: {
            embeddingStatus: "PENDING",
        },
    });

    let embeddedCount = 0;

    try {
        while (true) {
            // 2. Query ONLY PENDING chunks for this document
            const pendingChunks = await prisma.documentChunk.findMany({
                where: {
                    documentId,
                    embeddingStatus: "PENDING",
                },
                orderBy: {
                    chunkIndex: "asc",
                },
                take: EMBEDDING_BATCH_SIZE,
            });

            if (pendingChunks.length === 0) {
                break;
            }

            logger.info(
                `🧠 Generating embeddings for ${pendingChunks.length} chunks (starting from chunk #${pendingChunks[0]?.chunkIndex}) for doc ${documentId}`
            );

            // 3. Mark the batch as PROCESSING in DB
            await prisma.documentChunk.updateMany({
                where: {
                    id: { in: pendingChunks.map((c) => c.id) },
                },
                data: {
                    embeddingStatus: "PROCESSING",
                },
            });

            try {
                const batchInputs = pendingChunks.map((chunk) => ({ text: chunk.content }));
                // 4. Gemini batch embedding with RETRIEVAL_DOCUMENT taskType (with auto-retry on 429)
                const { embeddings, tokenCount: batchTokens } = await generateEmbeddingsWithUsage(
                    batchInputs,
                    "RETRIEVAL_DOCUMENT"
                );

                // 5. Save to pgvector & mark COMPLETED
                await saveEmbeddings(
                    pendingChunks.map((chunk, index) => ({
                        chunkId: chunk.id,
                        embedding: embeddings[index]!,
                    }))
                );

                void recordTokenUsage({
                    userId: docMeta.tenantId,
                    documentId,
                    operation: TokenOperation.EMBED_DOCUMENT,
                    model: EMBEDDING_MODEL,
                    usage: {
                        promptTokens: batchTokens,
                        totalTokens: batchTokens,
                    },
                });

                embeddedCount += pendingChunks.length;
                await sleep(500); // Polite pause between batches to smooth out token rate limits
            } catch (batchError: any) {
                logger.error(
                    `❌ Failed to generate/save embeddings for chunk batch starting at #${pendingChunks[0]?.chunkIndex}: ${batchError?.message || batchError}`
                );

                // Mark current batch as FAILED
                await prisma.documentChunk.updateMany({
                    where: {
                        id: { in: pendingChunks.map((c) => c.id) },
                    },
                    data: {
                        embeddingStatus: "FAILED",
                    },
                });
                throw batchError;
            }
        }

        // 6. Check if any chunk failed
        const failedCount = await prisma.documentChunk.count({
            where: {
                documentId,
                embeddingStatus: "FAILED",
            },
        });

        if (failedCount > 0) {
            await prisma.document.update({
                where: { id: documentId },
                data: {
                    status: "FAILED",
                    embeddingStatus: "FAILED",
                },
            });
            throw new Error(
                `Document ${documentId} finished with ${failedCount} failed chunks`
            );
        }

        const totalChunks = await prisma.documentChunk.count({
            where: { documentId },
        });

        // 7. Transition document status to READY and embeddingStatus to COMPLETED
        const updatedDoc = await prisma.document.update({
            where: { id: documentId },
            data: {
                status: "READY",
                embeddingStatus: "COMPLETED",
            },
            select: {
                tenantId: true,
            },
        });

        // Invalidate tenant-wide semantic cache so new document content can be retrieved
        await invalidateDocumentCache(updatedDoc.tenantId, documentId);

        logger.info(
            `🎉 Document ${documentId} is READY! (${totalChunks} chunks embedded in pgvector)`
        );

        return {
            totalChunks,
            embeddedChunks: embeddedCount,
        };
    } catch (error) {
        logger.error(`Failed to process embeddings for document ${documentId}:`, error);

        await prisma.document.update({
            where: { id: documentId },
            data: {
                status: "FAILED",
                embeddingStatus: "FAILED",
            },
        });

        throw error;
    }
};