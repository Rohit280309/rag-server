import { createHash } from "node:crypto";
import { isRedisReady, redis } from "../config/redis.js";
import { logger } from "../config/logger.js";

const INDEX_NAME = "idx:rag_semantic_cache";
const SEMANTIC_KEY_PREFIX = "rag:sc:";
const EXACT_KEY_PREFIX = "rag:exact:";
const DOC_TRACKING_PREFIX = "rag:cache:idx:doc:";

const EMBEDDING_DIMENSION = 768;
const CACHE_TTL_SECONDS = Number(process.env.SEMANTIC_CACHE_TTL_SECONDS || 60 * 60 * 24); // 24h
const SIMILARITY_THRESHOLD = Number(process.env.SEMANTIC_CACHE_THRESHOLD || 0.97);

const QUESTION_STARTERS = new Set([
    "what", "when", "where", "which", "who", "whom", "whose", "why", "how",
    "does", "do", "did", "is", "are", "was", "were", "can", "could", "will",
    "would", "should", "may", "might", "if", "according", "please", "explain",
    "tell", "show", "list", "give", "find", "describe", "summarize", "compare",
]);

/**
 * Extracts numbers, identifiers (camelCase/snake_case/kebab-case), and proper nouns
 * so a semantic cache hit cannot conflate queries with different entities or thresholds.
 */
const extractCriticalTokens = (text: string): Set<string> => {
    const tokens = new Set<string>();
    const rawWords = text.match(/[A-Za-z0-9_.-]+/g) ?? [];

    for (const word of rawWords) {
        const cleaned = word.replace(/^[.-]+|[.-]+$/g, "");
        if (!cleaned) continue;

        const hasDigit = /\d/.test(cleaned);
        const isIdentifier = /[_-]/.test(cleaned) || /[a-z][A-Z]/.test(cleaned);
        const isCapitalized = /^[A-Z][a-zA-Z0-9]*$/.test(cleaned);

        if (hasDigit || isIdentifier) {
            tokens.add(cleaned.toLowerCase());
        } else if (isCapitalized && !QUESTION_STARTERS.has(cleaned.toLowerCase())) {
            tokens.add(cleaned.toLowerCase());
        }
    }

    return tokens;
};

const hasMatchingCriticalTokens = (
    incomingQuery: string,
    cachedQuery?: string
): boolean => {
    if (!cachedQuery) return true;
    const incomingTokens = extractCriticalTokens(incomingQuery);
    const cachedTokens = extractCriticalTokens(cachedQuery);

    if (incomingTokens.size === 0 && cachedTokens.size === 0) {
        return true;
    }
    if (incomingTokens.size !== cachedTokens.size) {
        return false;
    }
    for (const token of incomingTokens) {
        if (!cachedTokens.has(token)) {
            return false;
        }
    }
    return true;
};

export interface CachedSource {
    documentId: string;
    fileName?: string | undefined;
    chunkIndex: number;
    similarity: number;
}

export interface SemanticCacheHit {
    answer: string;
    sources: CachedSource[];
    cacheType: "exact" | "semantic";
    similarity: number;
    matchedQuery?: string;
}

interface CacheScopeInput {
    tenantId: string;
    attachedDocIds: string[];
    timeZone?: string | undefined;
}

interface StoreCacheInput extends CacheScopeInput {
    query: string;
    embedding: number[];
    answer: string;
    sources: CachedSource[];
}

let indexInitPromise: Promise<boolean> | null = null;

/**
 * Ensures the RediSearch HNSW vector index exists in Redis 8.
 */
const ensureVectorIndex = async (): Promise<boolean> => {
    if (!isRedisReady()) {
        return false;
    }

    if (!indexInitPromise) {
        indexInitPromise = (async () => {
            try {
                const existing = (await redis.call("FT._LIST")) as string[];
                if (Array.isArray(existing) && existing.includes(INDEX_NAME)) {
                    return true;
                }

                await redis.call(
                    "FT.CREATE",
                    INDEX_NAME,
                    "ON",
                    "HASH",
                    "PREFIX",
                    "1",
                    SEMANTIC_KEY_PREFIX,
                    "SCHEMA",
                    "scopeHash",
                    "TAG",
                    "tenantId",
                    "TAG",
                    "embedding",
                    "VECTOR",
                    "HNSW",
                    "6",
                    "TYPE",
                    "FLOAT32",
                    "DIM",
                    String(EMBEDDING_DIMENSION),
                    "DISTANCE_METRIC",
                    "COSINE"
                );

                logger.info(`⚡ Created Redis 8 vector cache index "${INDEX_NAME}" (HNSW, COSINE, dim=${EMBEDDING_DIMENSION})`);
                return true;
            } catch (error: any) {
                if (typeof error?.message === "string" && error.message.includes("Index already exists")) {
                    return true;
                }
                indexInitPromise = null;
                logger.warn(`⚠️ Failed to initialize Redis vector cache index: ${error?.message || error}`);
                return false;
            }
        })();
    }

    return indexInitPromise;
};

/**
 * Non-blocking warmup on server startup to pre-create the Redis 8 HNSW index.
 */
export const warmUpSemanticCache = (): void => {
    // Wait briefly for initial TCP handshake if server just booted
    const tryInit = () => {
        if (isRedisReady()) {
            void ensureVectorIndex();
        } else {
            redis.once("ready", () => {
                void ensureVectorIndex();
            });
        }
    };
    tryInit();
};

const getLocalDateKey = (timeZone?: string): string => {
    try {
        return new Intl.DateTimeFormat("en-CA", {
            timeZone: timeZone || "UTC",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        }).format(new Date());
    } catch {
        return new Date().toISOString().slice(0, 10);
    }
};

const normalizeQuery = (query: string): string =>
    query.trim().toLowerCase().replace(/\s+/g, " ");

const computeScopeHash = ({ tenantId, attachedDocIds, timeZone }: CacheScopeInput): string => {
    const sortedDocIds = [...attachedDocIds].sort();
    const dateKey = getLocalDateKey(timeZone);
    const payload = JSON.stringify({
        tenantId,
        docIds: sortedDocIds,
        dateKey,
    });
    return createHash("sha256").update(payload).digest("hex").slice(0, 24);
};

const hashText = (value: string): string =>
    createHash("sha256").update(value).digest("hex").slice(0, 32);

const floatArrayToBuffer = (embedding: number[]): Buffer => {
    const float32 = Float32Array.from(embedding);
    return Buffer.from(float32.buffer, float32.byteOffset, float32.byteLength);
};

const parseSearchFields = (fieldsArray: unknown[]): Record<string, string> => {
    const record: Record<string, string> = {};
    for (let i = 0; i < fieldsArray.length; i += 2) {
        const key = String(fieldsArray[i]);
        const value = fieldsArray[i + 1];
        if (value !== undefined && value !== null) {
            record[key] = String(value);
        }
    }
    return record;
};

/**
 * Extracts key/value fields from the top result of an FT.SEARCH reply,
 * supporting both Redis 8 structured arrays (["results", [["id", ..., "extra_attributes", [...]]]])
 * and legacy flat RESP2 arrays ([totalCount, docKey, [...]]).
 */
const extractTopSearchFields = (rawReply: unknown): Record<string, string> | null => {
    if (!Array.isArray(rawReply) || rawReply.length === 0) {
        return null;
    }

    // Redis 8 format: ["attributes", ..., "results", [ [ "id", "...", "extra_attributes", [k, v, ...] ] ], "total_results", N]
    if (typeof rawReply[0] === "string") {
        const resultsIdx = rawReply.indexOf("results");
        if (resultsIdx === -1 || !Array.isArray(rawReply[resultsIdx + 1])) {
            return null;
        }
        const results = rawReply[resultsIdx + 1] as unknown[];
        if (results.length === 0 || !Array.isArray(results[0])) {
            return null;
        }
        const firstDoc = results[0] as unknown[];
        const extraIdx = firstDoc.indexOf("extra_attributes");
        if (extraIdx !== -1 && Array.isArray(firstDoc[extraIdx + 1])) {
            return parseSearchFields(firstDoc[extraIdx + 1] as unknown[]);
        }
        return null;
    }

    // Legacy Redis 7 RESP2 flat format: [totalHits, docKey, [k, v, ...]]
    const totalHits = Number(rawReply[0] || 0);
    if (totalHits > 0 && Array.isArray(rawReply[2])) {
        return parseSearchFields(rawReply[2] as unknown[]);
    }

    return null;
};

/**
 * Tier 1: Exact normalized query cache lookup (zero AI calls on hit).
 */
export const lookupExactCache = async (
    query: string,
    scope: CacheScopeInput
): Promise<SemanticCacheHit | null> => {
    if (!isRedisReady()) {
        return null;
    }

    try {
        const scopeHash = computeScopeHash(scope);
        const queryHash = hashText(normalizeQuery(query));
        const exactKey = `${EXACT_KEY_PREFIX}${scopeHash}:${queryHash}`;

        const raw = await redis.get(exactKey);
        if (!raw) {
            return null;
        }

        const parsed = JSON.parse(raw) as {
            answer: string;
            sources: CachedSource[];
            query?: string;
        };

        logger.info(`⚡ Exact Cache HIT for query "${query.slice(0, 60)}" (scope: ${scopeHash})`);
        return {
            answer: parsed.answer,
            sources: parsed.sources || [],
            cacheType: "exact",
            similarity: 1,
            ...(parsed.query ? { matchedQuery: parsed.query } : {}),
        };
    } catch (error: any) {
        logger.warn(`Exact cache lookup failed: ${error?.message || error}`);
        return null;
    }
};

/**
 * Tier 2: Vector similarity cache lookup via Redis 8 RediSearch HNSW index.
 */
export const lookupSemanticCache = async (
    query: string,
    embedding: number[],
    scope: CacheScopeInput
): Promise<SemanticCacheHit | null> => {
    if (!isRedisReady() || embedding.length !== EMBEDDING_DIMENSION) {
        return null;
    }

    try {
        const indexReady = await ensureVectorIndex();
        if (!indexReady) {
            return null;
        }

        const scopeHash = computeScopeHash(scope);
        const vectorBuf = floatArrayToBuffer(embedding);
        const filterQuery = `(@scopeHash:{${scopeHash}})=>[KNN 1 @embedding $vec AS vector_score]`;

        const rawReply = (await redis.call(
            "FT.SEARCH",
            INDEX_NAME,
            filterQuery,
            "PARAMS",
            "2",
            "vec",
            vectorBuf,
            "SORTBY",
            "vector_score",
            "ASC",
            "RETURN",
            "4",
            "vector_score",
            "query",
            "answer",
            "sources",
            "DIALECT",
            "2"
        )) as unknown[];

        const fields = extractTopSearchFields(rawReply);
        if (!fields) {
            return null;
        }
        const cosineDistance = Number(fields.vector_score);
        if (!Number.isFinite(cosineDistance)) {
            return null;
        }

        const cosineSimilarity = Number((1 - cosineDistance).toFixed(4));
        if (cosineSimilarity < SIMILARITY_THRESHOLD) {
            return null;
        }

        if (!hasMatchingCriticalTokens(query, fields.query)) {
            logger.info(
                `🛡️ Semantic Cache SKIPPED due to differing entities/numbers (query="${query.slice(0, 50)}" vs "${(fields.query || "").slice(0, 50)}")`
            );
            return null;
        }

        if (!fields.answer) {
            return null;
        }

        const parsedSources = fields.sources
            ? (JSON.parse(fields.sources) as CachedSource[])
            : [];

        logger.info(
            `⚡ Semantic Cache HIT (similarity=${cosineSimilarity}, query="${query.slice(0, 50)}" ~= "${(fields.query || "").slice(0, 50)}")`
        );

        return {
            answer: fields.answer,
            sources: parsedSources,
            cacheType: "semantic",
            similarity: cosineSimilarity,
            ...(fields.query ? { matchedQuery: fields.query } : {}),
        };
    } catch (error: any) {
        logger.warn(`Semantic cache lookup failed: ${error?.message || error}`);
        return null;
    }
};

/**
 * Stores a query + embedding + answer + sources into both Tier 1 (Exact) and Tier 2 (Vector HNSW) caches.
 */
export const storeSemanticCache = async ({
    tenantId,
    attachedDocIds,
    timeZone,
    query,
    embedding,
    answer,
    sources,
}: StoreCacheInput): Promise<void> => {
    if (!isRedisReady() || embedding.length !== EMBEDDING_DIMENSION || !answer.trim()) {
        return;
    }

    try {
        await ensureVectorIndex();

        const scopeHash = computeScopeHash({ tenantId, attachedDocIds, timeZone });
        const normalized = normalizeQuery(query);
        const queryHash = hashText(normalized);

        const exactKey = `${EXACT_KEY_PREFIX}${scopeHash}:${queryHash}`;
        const semanticKey = `${SEMANTIC_KEY_PREFIX}${scopeHash}:${queryHash}`;
        const vectorBuf = floatArrayToBuffer(embedding);
        const serializedSources = JSON.stringify(sources);

        const pipeline = redis.pipeline();

        // Tier 1: Exact key
        pipeline.set(
            exactKey,
            JSON.stringify({ query, answer, sources }),
            "EX",
            CACHE_TTL_SECONDS
        );

        // Tier 2: Vector Hash indexed by RediSearch
        pipeline.hset(semanticKey, {
            scopeHash,
            tenantId,
            query,
            answer,
            sources: serializedSources,
            embedding: vectorBuf,
        });
        pipeline.expire(semanticKey, CACHE_TTL_SECONDS);

        // Track keys per document (or __ALL__ for tenant-wide queries) for clean invalidation
        const trackedDocIds = attachedDocIds.length > 0 ? attachedDocIds : ["__ALL__"];
        for (const docId of trackedDocIds) {
            const docSetKey = `${DOC_TRACKING_PREFIX}${tenantId}:${docId}`;
            pipeline.sadd(docSetKey, exactKey, semanticKey);
            pipeline.expire(docSetKey, CACHE_TTL_SECONDS);
        }

        await pipeline.exec();
    } catch (error: any) {
        logger.warn(`Failed to store semantic cache entry: ${error?.message || error}`);
    }
};

/**
 * Invalidates cached answers involving a specific document (and tenant-wide __ALL__ queries)
 * whenever a document is newly ingested/ready or deleted.
 */
export const invalidateDocumentCache = async (
    tenantId: string,
    documentId?: string
): Promise<void> => {
    if (!isRedisReady()) {
        return;
    }

    try {
        const trackingKeys = [`${DOC_TRACKING_PREFIX}${tenantId}:__ALL__`];
        if (documentId) {
            trackingKeys.push(`${DOC_TRACKING_PREFIX}${tenantId}:${documentId}`);
        }

        const keysToDelete = new Set<string>();
        for (const setKey of trackingKeys) {
            const members = await redis.smembers(setKey);
            for (const key of members) {
                keysToDelete.add(key);
            }
            keysToDelete.add(setKey);
        }

        if (keysToDelete.size > 0) {
            await redis.del(...Array.from(keysToDelete));
            logger.info(
                `🧹 Invalidated ${keysToDelete.size} semantic cache keys for tenant ${tenantId}${documentId ? ` (doc ${documentId})` : ""}`
            );
        }
    } catch (error: any) {
        logger.warn(`Failed to invalidate document cache: ${error?.message || error}`);
    }
};
