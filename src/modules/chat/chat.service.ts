import { geminiClient } from "../../config/gemini.js";
import { logger } from "../../config/logger.js";
import type { User } from "../../generated/prisma/index.js";
import { generateQueryEmbedding } from "../../services/embedding.service.js";
import { searchHybridChunks } from "../../services/vector.service.js";
import {
    findUserChats,
    findChatById,
    createChat,
    attachDocumentToChat,
    detachDocumentFromChat,
    deleteChat,
    createMessage,
    updateChatTitle,
} from "./chat.repository.js";

const GENERATION_MODEL = "gemini-2.5-flash";

/**
 * Rewrites a follow-up user question into an independent, standalone search query
 * by resolving ambiguous pronouns ("it", "they", "this") and implicit context from prior messages.
 */
export const rewriteFollowUpQuery = async (
    question: string,
    history?: Array<{ role: string; content: string }> | undefined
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

interface GenerateAnswerInput {
    question: string;
    context: string;
}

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

export const createChatService = async (
    userId: string,
    title?: string,
    documentId?: string
) => {
    const chat = await createChat(userId, title);
    if (documentId) {
        await attachDocumentToChat(chat.id, documentId);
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

export const chatAnswerService = async (
    question: string,
    user: User,
    chatId?: string | undefined,
    documentId?: string | undefined,
    timeZone?: string | undefined
) => {
    let currentChat: any = null;

    if (chatId) {
        currentChat = await findChatById(chatId, user.id);
    }

    if (!currentChat) {
        const defaultTitle =
            question.length > 40 ? `${question.slice(0, 37)}...` : question;
        currentChat = await createChat(user.id, defaultTitle);
    }

    if (documentId) {
        const alreadyAttached = currentChat.documents?.some(
            (d: any) => d.documentId === documentId
        );
        if (!alreadyAttached) {
            await attachDocumentToChat(currentChat.id, documentId);
            currentChat = await findChatById(currentChat.id, user.id);
        }
    }

    // Rewrite follow-up question into standalone search query if previous conversation history exists
    const previousMessages = currentChat.messages || [];
    const searchQuery = await rewriteFollowUpQuery(question, previousMessages);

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

    // Embed search query with RETRIEVAL_QUERY taskType
    const questionEmbedding = await generateQueryEmbedding(searchQuery);

    // Scope search to documents attached to this chat if any exist
    const attachedDocIds = currentChat.documents?.map((d: any) => d.documentId) || [];
    const chunks = await searchHybridChunks(
        searchQuery,
        questionEmbedding,
        8,
        user.id,
        attachedDocIds.length > 0 ? attachedDocIds : undefined
    );

    let answer = "";
    let sources: Array<{ documentId: string; chunkIndex: number; similarity: number }> = [];

    if (chunks.length === 0) {
        answer =
            attachedDocIds.length > 0
                ? "I couldn't find relevant information in the documents attached to this chat."
                : "I couldn't find relevant information in your uploaded documents. Please attach or upload a document to get started.";
    } else {
        const context = chunks
            .map((chunk, index) => {
                const label = chunk.fileName
                    ? `[Source ${index + 1}: ${chunk.fileName} (Chunk #${chunk.chunkIndex + 1})]`
                    : `[Source ${index + 1}: Document ${chunk.documentId.slice(0, 8)} (Chunk #${chunk.chunkIndex + 1})]`;
                return `${label}\n${chunk.content.trim()}`;
            })
            .join("\n\n---\n\n");

        answer = await generateAnswer({
            question,
            context,
            history: currentChat.messages,
            timeZone,
        });

        sources = chunks.map((chunk) => ({
            documentId: chunk.documentId,
            fileName: chunk.fileName || undefined,
            chunkIndex: chunk.chunkIndex,
            similarity: chunk.similarity,
        }));
    }

    // Save assistant message
    const assistantMessage = await createMessage(
        currentChat.id,
        "assistant",
        answer,
        sources
    );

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
   - Answer the user's specific question directly in the very first sentence.
   - If the user asks for a specific quantity, duration, calculation, status, or fact, state the exact computed result immediately.
   - Be concise and focused. Do NOT regurgitate the document's entire background, candidate history, or unrelated sections unless the user explicitly asks for a full overview.

2. Temporal Reasoning & Date Math:
   - When calculating durations for items marked as "Present", "Currently", "Ongoing", or "Active", compute the elapsed time up to the Current System Date (${currentDate}).
   - When asked for total experience or duration, sum the individual periods accurately and present the total clearly in years and months (e.g., "X years and Y months"). Provide a concise 1-2 bullet breakdown showing how each period contributes to the total.

3. Grounding & Citations:
   - Ground all statements strictly in the provided excerpts. Connect implied concepts, synonyms, or role titles flexibly.
   - Attribute facts to their sources (e.g., "[Source 1]" or by file name).
   - Only state that information is unavailable if the excerpts contain zero relevant data.

4. Formatting:
   - Use clean, readable markdown (bold key metrics, concise bullet points). Avoid repetitive preamble, meta-commentary, or speculative disclaimers.

Answer:
    `;
};

export const generateAnswer = async ({
    question,
    context,
    history,
    timeZone,
}: GenerateAnswerInput & {
    history?: Array<{ role: string; content: string }> | undefined;
    timeZone?: string | undefined;
}): Promise<string> => {
    const prompt = buildAugmentedPrompt(question, context, history, timeZone);

    const response = await geminiClient.models.generateContent({
        model: GENERATION_MODEL,
        contents: prompt,
    });

    const answer = response.text?.trim();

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
}: {
    question: string;
    context: string;
    history?: Array<{ role: string; content: string }> | undefined;
    onChunk: (text: string) => void;
    timeZone?: string | undefined;
}): Promise<string> => {
    const prompt = buildAugmentedPrompt(question, context, history, timeZone);

    const responseStream = await geminiClient.models.generateContentStream({
        model: GENERATION_MODEL,
        contents: prompt,
    });

    let fullAnswer = "";
    for await (const chunk of responseStream) {
        const text = chunk.text;
        if (text) {
            fullAnswer += text;
            onChunk(text);
        }
    }

    return fullAnswer.trim();
};

export const chatAnswerStreamService = async (
    question: string,
    user: User,
    chatId: string | undefined,
    documentId: string | undefined,
    onChunk: (text: string) => void,
    onMeta: (meta: any) => void,
    timeZone?: string | undefined
) => {
    let currentChat: any = null;

    if (chatId) {
        currentChat = await findChatById(chatId, user.id);
    }

    if (!currentChat) {
        const defaultTitle =
            question.length > 40 ? `${question.slice(0, 37)}...` : question;
        currentChat = await createChat(user.id, defaultTitle);
    }

    if (documentId) {
        const alreadyAttached = currentChat.documents?.some(
            (d: any) => d.documentId === documentId
        );
        if (!alreadyAttached) {
            await attachDocumentToChat(currentChat.id, documentId);
            currentChat = await findChatById(currentChat.id, user.id);
        }
    }

    // Rewrite follow-up question into standalone search query if previous conversation history exists
    const previousMessages = currentChat.messages || [];
    const searchQuery = await rewriteFollowUpQuery(question, previousMessages);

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

    // Embed search query with RETRIEVAL_QUERY taskType
    const questionEmbedding = await generateQueryEmbedding(searchQuery);

    // Scope hybrid search with RRF to attached documents
    const attachedDocIds = currentChat.documents?.map((d: any) => d.documentId) || [];
    const chunks = await searchHybridChunks(
        searchQuery,
        questionEmbedding,
        8,
        user.id,
        attachedDocIds.length > 0 ? attachedDocIds : undefined
    );

    let answer = "";
    let sources: Array<{ documentId: string; chunkIndex: number; similarity: number }> = [];

    if (chunks.length === 0) {
        answer =
            attachedDocIds.length > 0
                ? "I couldn't find relevant information in the documents attached to this chat."
                : "I couldn't find relevant information in your uploaded documents. Please attach or upload a document to get started.";
        onChunk(answer);
    } else {
        const context = chunks
            .map((chunk, index) => {
                const label = chunk.fileName
                    ? `[Source ${index + 1}: ${chunk.fileName} (Chunk #${chunk.chunkIndex + 1})]`
                    : `[Source ${index + 1}: Document ${chunk.documentId.slice(0, 8)} (Chunk #${chunk.chunkIndex + 1})]`;
                return `${label}\n${chunk.content.trim()}`;
            })
            .join("\n\n---\n\n");

        sources = chunks.map((chunk) => ({
            documentId: chunk.documentId,
            fileName: chunk.fileName || undefined,
            chunkIndex: chunk.chunkIndex,
            similarity: chunk.similarity,
        }));

        answer = await generateAnswerStream({
            question,
            context,
            history: currentChat.messages,
            onChunk,
            timeZone,
        });
    }

    // Save assistant message
    const assistantMessage = await createMessage(
        currentChat.id,
        "assistant",
        answer,
        sources
    );

    return {
        chatId: currentChat.id,
        answer,
        sources,
        userMessage,
        assistantMessage,
    };
};