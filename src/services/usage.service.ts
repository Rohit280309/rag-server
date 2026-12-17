import prisma from "../config/db.js";
import { logger } from "../config/logger.js";
import { CacheHitType, TokenOperation } from "../generated/prisma/index.js";

export interface GeminiUsageMetadataLike {
    promptTokenCount?: number | undefined;
    candidatesTokenCount?: number | undefined;
    thoughtsTokenCount?: number | undefined;
    cachedContentTokenCount?: number | undefined;
    totalTokenCount?: number | undefined;
}

export interface UsageCounts {
    promptTokens: number;
    candidatesTokens: number;
    thoughtsTokens: number;
    cachedTokens: number;
    totalTokens: number;
}

export interface RecordTokenUsageInput {
    userId: string;
    operation: TokenOperation;
    model: string;
    chatId?: string | undefined;
    documentId?: string | undefined;
    messageId?: string | undefined;
    cacheHit?: CacheHitType | undefined;
    usage?: Partial<UsageCounts> | undefined;
}

interface ModelPricing {
    inputPerMillion: number;
    outputPerMillion: number;
    cachedInputPerMillion: number;
}

const MODEL_PRICING: Record<string, ModelPricing> = {
    "gemini-2.5-flash": {
        inputPerMillion: 0.3,
        outputPerMillion: 2.5,
        cachedInputPerMillion: 0.03,
    },
    "gemini-embedding-001": {
        inputPerMillion: 0.15,
        outputPerMillion: 0,
        cachedInputPerMillion: 0,
    },
};

export const estimateTokens = (text: string): number => {
    if (!text) return 0;
    return Math.max(1, Math.ceil(text.length / 4));
};

export const extractGeminiUsage = (
    usageMetadata?: GeminiUsageMetadataLike | null
): UsageCounts => {
    const promptTokens = usageMetadata?.promptTokenCount ?? 0;
    const candidatesTokens = usageMetadata?.candidatesTokenCount ?? 0;
    const thoughtsTokens = usageMetadata?.thoughtsTokenCount ?? 0;
    const cachedTokens = usageMetadata?.cachedContentTokenCount ?? 0;
    const computedTotal = promptTokens + candidatesTokens + thoughtsTokens;
    const totalTokens = usageMetadata?.totalTokenCount ?? computedTotal;

    return {
        promptTokens,
        candidatesTokens,
        thoughtsTokens,
        cachedTokens,
        totalTokens,
    };
};

export const calculateEstimatedCostUsd = (
    model: string,
    counts: UsageCounts
): number => {
    const pricing = MODEL_PRICING[model];
    if (!pricing) return 0;

    const nonCachedInput = Math.max(0, counts.promptTokens - counts.cachedTokens);
    const outputTokens = counts.candidatesTokens + counts.thoughtsTokens;

    const cost =
        (nonCachedInput / 1_000_000) * pricing.inputPerMillion +
        (counts.cachedTokens / 1_000_000) * pricing.cachedInputPerMillion +
        (outputTokens / 1_000_000) * pricing.outputPerMillion;

    return Number(cost.toFixed(6));
};

export const recordTokenUsage = async (
    input: RecordTokenUsageInput
): Promise<void> => {
    try {
        const counts: UsageCounts = {
            promptTokens: input.usage?.promptTokens ?? 0,
            candidatesTokens: input.usage?.candidatesTokens ?? 0,
            thoughtsTokens: input.usage?.thoughtsTokens ?? 0,
            cachedTokens: input.usage?.cachedTokens ?? 0,
            totalTokens:
                input.usage?.totalTokens ??
                (input.usage?.promptTokens ?? 0) +
                    (input.usage?.candidatesTokens ?? 0) +
                    (input.usage?.thoughtsTokens ?? 0),
        };

        const cacheHit = input.cacheHit ?? CacheHitType.MISS;
        const estimatedCostUsd =
            cacheHit === CacheHitType.MISS
                ? calculateEstimatedCostUsd(input.model, counts)
                : 0;

        await prisma.tokenUsageLog.create({
            data: {
                userId: input.userId,
                operation: input.operation,
                model: input.model,
                chatId: input.chatId ?? null,
                documentId: input.documentId ?? null,
                messageId: input.messageId ?? null,
                promptTokens: counts.promptTokens,
                candidatesTokens: counts.candidatesTokens,
                thoughtsTokens: counts.thoughtsTokens,
                cachedTokens: counts.cachedTokens,
                totalTokens: counts.totalTokens,
                cacheHit,
                estimatedCostUsd,
            },
        });
    } catch (error) {
        logger.warn(
            `Failed to record token usage for user ${input.userId} (${input.operation}): ${
                error instanceof Error ? error.message : String(error)
            }`
        );
    }
};

export interface UsageSummaryOptions {
    days?: number | undefined;
    from?: Date | undefined;
    to?: Date | undefined;
}

export const getUserUsageSummary = async (
    userId: string,
    options: UsageSummaryOptions = {}
) => {
    const now = new Date();
    const days = options.days ?? 30;
    const to = options.to ?? now;
    const from =
        options.from ?? new Date(to.getTime() - days * 24 * 60 * 60 * 1000);

    const where = {
        userId,
        createdAt: {
            gte: from,
            lte: to,
        },
    };

    const [aggregate, operationGroups, modelGroups, cacheGroups, recentLogs] =
        await Promise.all([
            prisma.tokenUsageLog.aggregate({
                where,
                _count: { _all: true },
                _sum: {
                    promptTokens: true,
                    candidatesTokens: true,
                    thoughtsTokens: true,
                    cachedTokens: true,
                    totalTokens: true,
                    estimatedCostUsd: true,
                },
            }),
            prisma.tokenUsageLog.groupBy({
                by: ["operation"],
                where,
                _count: { _all: true },
                _sum: {
                    promptTokens: true,
                    candidatesTokens: true,
                    thoughtsTokens: true,
                    cachedTokens: true,
                    totalTokens: true,
                    estimatedCostUsd: true,
                },
            }),
            prisma.tokenUsageLog.groupBy({
                by: ["model"],
                where,
                _count: { _all: true },
                _sum: {
                    promptTokens: true,
                    candidatesTokens: true,
                    thoughtsTokens: true,
                    cachedTokens: true,
                    totalTokens: true,
                    estimatedCostUsd: true,
                },
            }),
            prisma.tokenUsageLog.groupBy({
                by: ["cacheHit"],
                where: {
                    ...where,
                    operation: TokenOperation.CHAT_GENERATION,
                },
                _count: { _all: true },
            }),
            prisma.tokenUsageLog.findMany({
                where,
                orderBy: { createdAt: "desc" },
                take: 20,
                select: {
                    id: true,
                    operation: true,
                    model: true,
                    cacheHit: true,
                    promptTokens: true,
                    candidatesTokens: true,
                    thoughtsTokens: true,
                    totalTokens: true,
                    estimatedCostUsd: true,
                    chatId: true,
                    documentId: true,
                    createdAt: true,
                },
            }),
        ]);

    const cacheStats = {
        miss: 0,
        exact: 0,
        semantic: 0,
    };

    for (const group of cacheGroups) {
        if (group.cacheHit === CacheHitType.MISS) {
            cacheStats.miss = group._count._all;
        } else if (group.cacheHit === CacheHitType.EXACT) {
            cacheStats.exact = group._count._all;
        } else if (group.cacheHit === CacheHitType.SEMANTIC) {
            cacheStats.semantic = group._count._all;
        }
    }

    return {
        period: {
            from: from.toISOString(),
            to: to.toISOString(),
        },
        totals: {
            requestCount: aggregate._count._all,
            promptTokens: aggregate._sum.promptTokens ?? 0,
            candidatesTokens: aggregate._sum.candidatesTokens ?? 0,
            thoughtsTokens: aggregate._sum.thoughtsTokens ?? 0,
            cachedTokens: aggregate._sum.cachedTokens ?? 0,
            totalTokens: aggregate._sum.totalTokens ?? 0,
            estimatedCostUsd: Number(aggregate._sum.estimatedCostUsd ?? 0),
        },
        byOperation: operationGroups.map((g) => ({
            operation: g.operation,
            requestCount: g._count._all,
            promptTokens: g._sum.promptTokens ?? 0,
            candidatesTokens: g._sum.candidatesTokens ?? 0,
            thoughtsTokens: g._sum.thoughtsTokens ?? 0,
            cachedTokens: g._sum.cachedTokens ?? 0,
            totalTokens: g._sum.totalTokens ?? 0,
            estimatedCostUsd: Number(g._sum.estimatedCostUsd ?? 0),
        })),
        byModel: modelGroups.map((g) => ({
            model: g.model,
            requestCount: g._count._all,
            promptTokens: g._sum.promptTokens ?? 0,
            candidatesTokens: g._sum.candidatesTokens ?? 0,
            thoughtsTokens: g._sum.thoughtsTokens ?? 0,
            cachedTokens: g._sum.cachedTokens ?? 0,
            totalTokens: g._sum.totalTokens ?? 0,
            estimatedCostUsd: Number(g._sum.estimatedCostUsd ?? 0),
        })),
        cacheStats,
        recentLogs: recentLogs.map((log) => ({
            ...log,
            estimatedCostUsd: Number(log.estimatedCostUsd),
        })),
    };
};
