import { geminiClient } from "../../config/gemini.js";
import { logger } from "../../config/logger.js";
import {
    CacheHitType,
    TokenOperation,
    type User,
} from "../../generated/prisma/index.js";
import { generateQueryEmbedding } from "../../services/embedding.service.js";
import {
    expandNeighborChunks,
    searchHybridChunks,
    type RetrievedChunk,
} from "../../services/vector.service.js";
import { rerankChunks } from "../../services/rerank.service.js";
import {
    lookupExactCache,
    lookupSemanticCache,
    storeSemanticCache,
} from "../../services/semanticCache.service.js";
import {
    extractGeminiUsage,
    recordTokenUsage,
    type GeminiUsageMetadataLike,
    type UsageCounts,
} from "../../services/usage.service.js";
import {
    findUserChats,
    findChatById,
    createChat,
    findOwnedDocumentIds,
    attachDocumentsToChat,
    attachDocumentToChat,
    detachDocumentFromChat,
    deleteChat,
    createMessage,
    updateChatTitle,
} from "./chat.repository.js";

const GENERATION_MODEL = "gemini-2.5-flash";

const HYBRID_CANDIDATE_LIMIT = 25;
const RERANK_TOP_K = 8;

interface GenerateAnswerInput {
    question: string;
    context: string;
}

interface RetrievedContextResult {
    context: string;
    sources: Array<{
        documentId: string;
        fileName?: string | undefined;
        chunkIndex: number;
        similarity: number;
    }>;
    emptyReason: string | null;
    cachedAnswer?: string | undefined;
    cacheHit?: CacheHitType | undefined;
    questionEmbedding?: number[] | undefined;
}

/**
 * Rewrites a follow-up user question into an independent, standalone search query
 * by resolving ambiguous pronouns ("it", "they", "this") and implicit context from prior messages.
 */
export const rewriteFollowUpQuery = async (
    question: string,
    history?: Array<{ role: string; content: string }> | undefined,
    usageContext?: { userId: string; chatId?: string | undefined }
): Promise<string> => {
    // If it's the first turn or no history exists, skip rewriting to avoid extra latency
    if (!history || history.length === 0) {
        return question;
    }

    // Take only the last 6 messages to stay concise, fast, and within limits
    const recentMessages = history.slice(-6);

    const historyText = recentMessages
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`)
        .join("\n");

    const prompt = `You are a search query reformulation assistant.
Given the conversation history and a follow-up question from the user, rewrite the follow-up question into an independent, self-contained search query.

Rules:
1. Replace ambiguous pronouns ("it", "they", "this", "that", "these", "such") with the exact subjects/entities mentioned earlier in the conversation.
2. Keep the query concise, natural, and keyword-rich for document retrieval.
3. If the user's question is already completely self-contained or is just a greeting/gratitude, return it unchanged.
4. Output ONLY the rewritten search query. Do not add quotes, markdown, explanations, or prefixes.

Conversation History:
${historyText}

Follow-up Question: ${question}

Standalone Search Query:`;

    try {
        const response = await geminiClient.models.generateContent({
            model: GENERATION_MODEL,
            contents: prompt,
            config: {
                temperature: 0.1,
                maxOutputTokens: 100,
            },
        });

        if (usageContext?.userId) {
            void recordTokenUsage({
                userId: usageContext.userId,
                chatId: usageContext.chatId,
                operation: TokenOperation.QUERY_REWRITE,
                model: GENERATION_MODEL,
                usage: extractGeminiUsage(response.usageMetadata),
            });
        }

        const rewritten = response.text?.trim();
        if (rewritten && rewritten !== question) {
            logger.info(`🔄 Rewrote follow-up query: "${question}" -> "${rewritten}"`);
        }
        return rewritten && rewritten.length > 0 ? rewritten : question;
    } catch (error) {
        logger.warn(`Failed to rewrite follow-up query, falling back to original: ${error}`);
        return question;
    }
};

const serializeChat = (chat: any) => {
    return {
        ...chat,
        documents: chat.documents?.map((d: any) => ({
            ...d,
            document: d.document
                ? {
                    ...d.document,
                    fileSize:
                        d.document.fileSize != null
                            ? Number(d.document.fileSize)
                            : 0,
                }
                : undefined,
        })),
    };
};

export const getUserChatsService = async (userId: string) => {
    const chats = await findUserChats(userId);
    return chats.map(serializeChat);
};

export const getChatDetailsService = async (chatId: string, userId: string) => {
    const chat = await findChatById(chatId, userId);
    if (!chat) {
        throw new Error("Chat not found");
    }
    return serializeChat(chat);
};

const mergeRequestedDocumentIds = (
    documentId?: string | undefined,
    documentIds?: string[] | undefined
): string[] => {
    const merged = [...(documentIds ?? [])];
    if (documentId) {
        merged.push(documentId);
    }
    return Array.from(new Set(merged));
};

const attachMissingDocuments = async (
    chat: any,
    userId: string,
    requestedDocIds: string[]
) => {
    if (requestedDocIds.length === 0) return chat;

    const alreadyAttached = new Set<string>(
        (chat.documents || []).map((d: any) => d.documentId)
    );
    const candidates = requestedDocIds.filter((id) => !alreadyAttached.has(id));
    if (candidates.length === 0) return chat;

    const ownedIds = await findOwnedDocumentIds(candidates, userId);
    if (ownedIds.length === 0) return chat;

    await attachDocumentsToChat(chat.id, ownedIds);
    return (await findChatById(chat.id, userId)) || chat;
};

const resolveAndPrepareChat = async (
    userId: string,
    question: string,
    chatId?: string | undefined,
    documentId?: string | undefined,
    documentIds?: string[] | undefined
) => {
    let currentChat: any = null;

    if (chatId) {
        currentChat = await findChatById(chatId, userId);
    }

    if (!currentChat) {
        const defaultTitle =
            question.length > 40 ? `${question.slice(0, 37)}...` : question;
        currentChat = await createChat(userId, defaultTitle);
    }

    const requestedDocIds = mergeRequestedDocumentIds(documentId, documentIds);
    return attachMissingDocuments(currentChat, userId, requestedDocIds);
};

export const createChatService = async (
    userId: string,
    title?: string,
    documentId?: string,
    documentIds?: string[]
) => {
    const chat = await createChat(userId, title);
    const requestedDocIds = mergeRequestedDocumentIds(documentId, documentIds);
    if (requestedDocIds.length > 0) {
        const ownedIds = await findOwnedDocumentIds(requestedDocIds, userId);
        await attachDocumentsToChat(chat.id, ownedIds);
    }
    const fullChat = await findChatById(chat.id, userId);
    return serializeChat(fullChat || chat);
};

export const attachDocumentService = async (
    chatId: string,
    documentId: string,
    userId: string
) => {
    const chat = await findChatById(chatId, userId);
    if (!chat) {
        throw new Error("Chat not found");
    }
    const ownedIds = await findOwnedDocumentIds([documentId], userId);
    if (ownedIds.length === 0) {
        throw new Error("Document not found");
    }
    const result = await attachDocumentToChat(chatId, documentId);
    return {
        ...result,
        document: result.document
            ? {
                ...result.document,
                fileSize:
                    result.document.fileSize != null
                        ? Number(result.document.fileSize)
                        : 0,
            }
            : undefined,
    };
};

export const detachDocumentService = async (
    chatId: string,
    documentId: string,
    userId: string
) => {
    const chat = await findChatById(chatId, userId);
    if (!chat) {
        throw new Error("Chat not found");
    }
    await detachDocumentFromChat(chatId, documentId);
    return { success: true };
};

export const deleteChatService = async (chatId: string, userId: string) => {
    await deleteChat(chatId, userId);
    return { success: true };
};

const stripSourceCitations = (text: string): string =>
    text
        .replace(/\s*\[Source\s+\d+(?:\s*,\s*(?:Source\s+)?\d+)*\]/gi, "")
        .trim();

const formatContextBlocks = (chunks: RetrievedChunk[]): string => {
    const contextBlocks: string[] = [];
    let lastChunk: RetrievedChunk | undefined;

    for (const chunk of chunks) {
        const label = chunk.fileName
            ? `Document: ${chunk.fileName}`
            : `Document: ${chunk.documentId.slice(0, 8)}`;

        if (
            lastChunk &&
            lastChunk.documentId === chunk.documentId &&
            chunk.chunkIndex === lastChunk.chunkIndex + 1 &&
            contextBlocks.length > 0
        ) {
            contextBlocks[contextBlocks.length - 1] =
                `${contextBlocks[contextBlocks.length - 1]}\n${chunk.content.trim()}`;
        } else {
            contextBlocks.push(`${label}\n${chunk.content.trim()}`);
        }
        lastChunk = chunk;
    }

    return contextBlocks.join("\n\n---\n\n");
};

const retrieveRerankedContext = async (
    searchQuery: string,
    userId: string,
    attachedDocIds: string[],
    timeZone?: string | undefined,
    chatId?: string | undefined
): Promise<RetrievedContextResult> => {
    const cacheScope = { tenantId: userId, attachedDocIds, timeZone };

    // Tier 1: Exact normalized query cache lookup (zero AI calls)
    const exactHit = await lookupExactCache(searchQuery, cacheScope);
    if (exactHit) {
        return {
            context: "",
            sources: exactHit.sources,
            emptyReason: null,
            cachedAnswer: stripSourceCitations(exactHit.answer),
            cacheHit: CacheHitType.EXACT,
        };
    }

    const questionEmbedding = await generateQueryEmbedding(searchQuery, {
        userId,
        chatId,
    });

    // Tier 2: Semantic vector similarity cache lookup via Redis 8 HNSW
    const semanticHit = await lookupSemanticCache(searchQuery, questionEmbedding, cacheScope);
    if (semanticHit) {
        return {
            context: "",
            sources: semanticHit.sources,
            emptyReason: null,
            cachedAnswer: stripSourceCitations(semanticHit.answer),
            cacheHit: CacheHitType.SEMANTIC,
        };
    }

    const candidateChunks = await searchHybridChunks(
        searchQuery,
        questionEmbedding,
        HYBRID_CANDIDATE_LIMIT,
        userId,
        attachedDocIds.length > 0 ? attachedDocIds : undefined
    );

    if (candidateChunks.length === 0) {
        return {
            context: "",
            sources: [],
            emptyReason:
                attachedDocIds.length > 0
                    ? "I couldn't find relevant information in the documents attached to this chat."
                    : "I couldn't find relevant information in your uploaded documents. Please attach or upload a document to get started.",
        };
    }

    const chunks = await rerankChunks(searchQuery, candidateChunks, RERANK_TOP_K);
    const expandedChunks = await expandNeighborChunks(chunks, userId, 1);
    const context = formatContextBlocks(expandedChunks);

    const sources = chunks.map((chunk) => ({
        documentId: chunk.documentId,
        fileName: chunk.fileName || undefined,
        chunkIndex: chunk.chunkIndex,
        similarity: chunk.similarity,
    }));

    return {
        context,
        sources,
        emptyReason: null,
        cacheHit: CacheHitType.MISS,
        questionEmbedding,
    };
};

const recordChatGenerationUsage = (params: {
    userId: string;
    chatId: string;
    messageId: string;
    cachedAnswer?: string | undefined;
    cacheHit?: CacheHitType | undefined;
    generationUsage?: UsageCounts | undefined;
}) => {
    if (params.cachedAnswer && params.cacheHit) {
        void recordTokenUsage({
            userId: params.userId,
            chatId: params.chatId,
            messageId: params.messageId,
            operation: TokenOperation.CHAT_GENERATION,
            model: GENERATION_MODEL,
            cacheHit: params.cacheHit,
        });
    } else if (params.generationUsage) {
        void recordTokenUsage({
            userId: params.userId,
            chatId: params.chatId,
            messageId: params.messageId,
            operation: TokenOperation.CHAT_GENERATION,
            model: GENERATION_MODEL,
            cacheHit: CacheHitType.MISS,
            usage: params.generationUsage,
        });
    }
};

export const chatAnswerService = async (
    question: string,
    user: User,
    chatId?: string | undefined,
    documentId?: string | undefined,
    timeZone?: string | undefined,
    documentIds?: string[] | undefined
) => {
    const currentChat = await resolveAndPrepareChat(
        user.id,
        question,
        chatId,
        documentId,
        documentIds
    );

    // Rewrite follow-up question into standalone search query if previous conversation history exists
    const previousMessages = currentChat.messages || [];
    const searchQuery = await rewriteFollowUpQuery(question, previousMessages, {
        userId: user.id,
        chatId: currentChat.id,
    });

    // Save user message
    const userMessage = await createMessage(currentChat.id, "user", question);

    // Auto-update title if default
    if (
        currentChat.title === "New Conversation" &&
        question &&
        question.trim()
    ) {
        const titleCandidate =
            question.length > 40 ? `${question.slice(0, 37)}...` : question;
        await updateChatTitle(currentChat.id, titleCandidate);
    }

    // Scope search to documents attached to this chat if any exist, check semantic cache, then rerank top candidates
    const attachedDocIds = currentChat.documents?.map((d: any) => d.documentId) || [];
    const { context, sources, emptyReason, cachedAnswer, cacheHit, questionEmbedding } =
        await retrieveRerankedContext(
            searchQuery,
            user.id,
            attachedDocIds,
            timeZone,
            currentChat.id
        );

    let answer = "";
    let generationUsage: UsageCounts | undefined;
    if (cachedAnswer) {
        answer = cachedAnswer;
    } else if (emptyReason) {
        answer = emptyReason;
    } else {
        answer = await generateAnswer({
            question,
            context,
            history: currentChat.messages,
            timeZone,
            onUsage: (usage) => {
                generationUsage = usage;
            },
        });

        if (questionEmbedding) {
            await storeSemanticCache({
                tenantId: user.id,
                attachedDocIds,
                timeZone,
                query: searchQuery,
                embedding: questionEmbedding,
                answer,
                sources,
            });
        }
    }

    // Save assistant message
    const assistantMessage = await createMessage(
        currentChat.id,
        "assistant",
        answer,
        sources
    );

    recordChatGenerationUsage({
        userId: user.id,
        chatId: currentChat.id,
        messageId: assistantMessage.id,
        cachedAnswer,
        cacheHit,
        generationUsage,
    });

    return {
        chatId: currentChat.id,
        answer,
        sources,
        userMessage,
        assistantMessage,
    };
};

const buildAugmentedPrompt = (
    question: string,
    context: string,
    history?: Array<{ role: string; content: string }> | undefined,
    timeZone?: string | undefined
): string => {
    let currentDate = "";
    try {
        currentDate = new Date().toLocaleDateString("en-US", {
            timeZone: timeZone || "UTC",
            weekday: "long",
            year: "numeric",
            month: "long",
            day: "numeric",
        });
    } catch {
        currentDate = new Date().toLocaleDateString("en-US", {
            timeZone: "UTC",
            weekday: "long",
            year: "numeric",
            month: "long",
            day: "numeric",
        });
    }

    const timeZoneNotice = timeZone ? ` (${timeZone})` : " (UTC)";

    let historySection = "";
    if (history && history.length > 0) {
        const recent = history.slice(-4);
        historySection = `\nRecent Conversation History:\n` +
            recent.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join("\n") +
            `\n`;
    }

    return `
You are an intelligent knowledge assistant analyzing the user's documents.

Current System Date: ${currentDate}${timeZoneNotice}

Context from Documents:
${context}
${historySection}
User's Question:
${question}

Instructions:
1. Direct Answer First:
   - Answer the user's specific question directly in the very first sentence, including any key qualification (e.g., "Yes, subject to...", "Only if...", or "Partially...").
   - If the user asks for a specific quantity, duration, calculation, status, or fact, state the exact computed result immediately.
   - Stay focused on what was asked rather than summarizing unrelated sections.

2. Completeness, Conditions & Exceptions:
   - Whenever the excerpts state conditions, prerequisites, thresholds, limits, exclusions, or exceptions that affect the answer, explicitly surface both what applies and what is excluded or requires approval/configuration.
   - When a rule or behavior depends on a baseline, scope, or definition stated in the documents, explicitly specify that baseline.

3. Temporal Reasoning & Date Math:
   - When calculating durations for items marked as "Present", "Currently", "Ongoing", or "Active", compute the elapsed time up to the Current System Date (${currentDate}).
   - When asked for total duration across multiple periods, sum the individual periods accurately and present the total clearly alongside a brief breakdown.

4. Grounding & Assumptions:
   - Ground all factual claims strictly in the provided excerpts. Connect implied concepts, synonyms, or role titles flexibly.
   - If answering requires an external calculation or general-knowledge estimate not explicitly written in the excerpts, clearly label it as an external estimate and note any relevant document rules or reference points that govern it.
   - Do NOT include inline source tags or bracketed citations such as "[Source 1]" or "[Source 2]" in your answer.
   - Only state that information is unavailable if the excerpts contain zero relevant data.

5. Formatting:
   - Use clean, readable markdown (bold key metrics, concise bullet points). Avoid repetitive preamble, meta-commentary, or speculative disclaimers.

Answer:
    `;
};

export const generateAnswer = async ({
    question,
    context,
    history,
    timeZone,
    onUsage,
}: GenerateAnswerInput & {
    history?: Array<{ role: string; content: string }> | undefined;
    timeZone?: string | undefined;
    onUsage?: ((usage: UsageCounts) => void) | undefined;
}): Promise<string> => {
    const prompt = buildAugmentedPrompt(question, context, history, timeZone);

    const response = await geminiClient.models.generateContent({
        model: GENERATION_MODEL,
        contents: prompt,
    });

    onUsage?.(extractGeminiUsage(response.usageMetadata));

    const answer = response.text ? stripSourceCitations(response.text) : undefined;

    if (!answer) {
        throw new Error("Gemini returned an empty answer");
    }

    return answer;
};

export const generateAnswerStream = async ({
    question,
    context,
    history,
    onChunk,
    timeZone,
    onUsage,
}: {
    question: string;
    context: string;
    history?: Array<{ role: string; content: string }> | undefined;
    onChunk: (text: string) => void;
    timeZone?: string | undefined;
    onUsage?: ((usage: UsageCounts) => void) | undefined;
}): Promise<string> => {
    const prompt = buildAugmentedPrompt(question, context, history, timeZone);

    const responseStream = await geminiClient.models.generateContentStream({
        model: GENERATION_MODEL,
        contents: prompt,
    });

    let fullAnswer = "";
    let latestUsage: GeminiUsageMetadataLike | undefined;
    for await (const chunk of responseStream) {
        if (chunk.usageMetadata) {
            latestUsage = chunk.usageMetadata;
        }
        const text = chunk.text;
        if (text) {
            fullAnswer += text;
            onChunk(text);
        }
    }

    onUsage?.(extractGeminiUsage(latestUsage));

    return stripSourceCitations(fullAnswer);
};

export const chatAnswerStreamService = async (
    question: string,
    user: User,
    chatId: string | undefined,
    documentId: string | undefined,
    onChunk: (text: string) => void,
    onMeta: (meta: any) => void,
    timeZone?: string | undefined,
    documentIds?: string[] | undefined
) => {
    const currentChat = await resolveAndPrepareChat(
        user.id,
        question,
        chatId,
        documentId,
        documentIds
    );

    // Rewrite follow-up question into standalone search query if previous conversation history exists
    const previousMessages = currentChat.messages || [];
    const searchQuery = await rewriteFollowUpQuery(question, previousMessages, {
        userId: user.id,
        chatId: currentChat.id,
    });

    // Save user message
    const userMessage = await createMessage(currentChat.id, "user", question);

    // Send metadata immediately to client
    onMeta({
        chatId: currentChat.id,
        userMessage,
    });

    // Auto-update title if default
    if (
        currentChat.title === "New Conversation" &&
        question &&
        question.trim()
    ) {
        const titleCandidate =
            question.length > 40 ? `${question.slice(0, 37)}...` : question;
        await updateChatTitle(currentChat.id, titleCandidate);
    }

    // Scope hybrid search with RRF to attached documents, check semantic cache, then rerank top candidates
    const attachedDocIds = currentChat.documents?.map((d: any) => d.documentId) || [];
    const { context, sources, emptyReason, cachedAnswer, cacheHit, questionEmbedding } =
        await retrieveRerankedContext(
            searchQuery,
            user.id,
            attachedDocIds,
            timeZone,
            currentChat.id
        );

    let answer = "";
    let generationUsage: UsageCounts | undefined;

    if (cachedAnswer) {
        answer = cachedAnswer;
        onChunk(answer);
    } else if (emptyReason) {
        answer = emptyReason;
        onChunk(answer);
    } else {
        answer = await generateAnswerStream({
            question,
            context,
            history: currentChat.messages,
            onChunk,
            timeZone,
            onUsage: (usage) => {
                generationUsage = usage;
            },
        });

        if (questionEmbedding) {
            await storeSemanticCache({
                tenantId: user.id,
                attachedDocIds,
                timeZone,
                query: searchQuery,
                embedding: questionEmbedding,
                answer,
                sources,
            });
        }
    }

    // Save assistant message
    const assistantMessage = await createMessage(
        currentChat.id,
        "assistant",
        answer,
        sources
    );

    recordChatGenerationUsage({
        userId: user.id,
        chatId: currentChat.id,
        messageId: assistantMessage.id,
        cachedAnswer,
        cacheHit,
        generationUsage,
    });

    return {
        chatId: currentChat.id,
        answer,
        sources,
        userMessage,
        assistantMessage,
    };
};