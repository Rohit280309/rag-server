import { Reranker } from "flashrank-js";
import { logger } from "../config/logger.js";
import type { RetrievedChunk } from "./vector.service.js";

const DEFAULT_RERANK_MODEL = process.env.RERANK_MODEL || "mini";
const DEFAULT_RERANK_DTYPE = (process.env.RERANK_DTYPE || "q8") as "q8" | "fp32" | "fp16" | "auto";

let rerankerPromise: Promise<Reranker> | null = null;

/**
 * Lazily initializes and caches a singleton FlashRank ONNX cross-encoder instance.
 * Concurrent callers share the same initialization promise.
 */
const getReranker = async (): Promise<Reranker> => {
    if (!rerankerPromise) {
        const startedAt = Date.now();
        logger.info(`Initializing FlashRank cross-encoder model ("${DEFAULT_RERANK_MODEL}", dtype: "${DEFAULT_RERANK_DTYPE}")...`);

        rerankerPromise = Reranker.create({
            model: DEFAULT_RERANK_MODEL,
            dtype: DEFAULT_RERANK_DTYPE,
        })
            .then((instance) => {
                logger.info(
                    `FlashRank model "${instance.modelId}" loaded in ${Date.now() - startedAt}ms`
                );
                return instance;
            })
            .catch((error) => {
                rerankerPromise = null;
                throw error;
            });
    }

    return rerankerPromise;
};

/**
 * Non-blocking warmup to preload the ONNX reranker at server startup
 * so the first user chat query doesn't pay cold-start load latency.
 */
export const warmUpReranker = (): void => {
    getReranker().catch((error) => {
        logger.warn(
            `FlashRank warmup failed (will fall back to RRF if needed): ${error instanceof Error ? error.message : String(error)
            }`
        );
    });
};

/**
 * Re-scores candidate chunks against the query using FlashRank's cross-encoder
 * and returns the topK chunks sorted by relevance score descending.
 * Falls back gracefully to the original RRF order if reranking fails.
 */
export const rerankChunks = async (
    query: string,
    chunks: RetrievedChunk[],
    topK = 5
): Promise<RetrievedChunk[]> => {
    if (chunks.length === 0 || topK <= 0) {
        return [];
    }

    if (chunks.length <= 1) {
        return chunks.slice(0, topK);
    }

    try {
        const startedAt = Date.now();
        const reranker = await getReranker();

        const ranked = await reranker.rerank({
            query,
            documents: chunks.map((chunk) => chunk.content),
            topN: Math.min(topK, chunks.length),
            returnDocuments: false,
            batchSize: 16,
        });

        const rerankedChunks: RetrievedChunk[] = [];
        for (const result of ranked) {
            const original = chunks[result.index];
            if (!original) continue;

            rerankedChunks.push({
                ...original,
                similarity: Number(result.score.toFixed(4)),
            });
        }

        logger.info(
            `FlashRank reranked ${chunks.length} candidates -> top ${rerankedChunks.length} in ${Date.now() - startedAt}ms (top score: ${rerankedChunks[0]?.similarity ?? 0})`
        );

        return rerankedChunks;
    } catch (error) {
        logger.warn(
            `FlashRank reranking failed, falling back to RRF order: ${error instanceof Error ? error.message : String(error)
            }`
        );
        return chunks.slice(0, topK);
    }
};
