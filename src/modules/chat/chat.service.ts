import { geminiClient } from "../../config/gemini.js";
import type { User } from "../../generated/prisma/index.js";
import { generateEmbeddings } from "../../services/embedding.service.js";
import { searchSimilarChunks } from "../../services/vector.service.js";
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
    chatId?: string,
    documentId?: string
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

    // Embed question
    const input = [{ text: question }];
    const [questionEmbedding] = await generateEmbeddings(input);
    if (!questionEmbedding) {
        throw new Error("Failed to generate question embedding");
    }

    // Scope search to documents attached to this chat if any exist
    const attachedDocIds = currentChat.documents?.map((d: any) => d.documentId) || [];
    const chunks = await searchSimilarChunks(
        questionEmbedding,
        5,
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
            .map(
                (chunk, index) =>
                    `[Source ${index + 1}]
                    Document ID: ${chunk.documentId}
                    Chunk: ${chunk.chunkIndex}
                    ${chunk.content}`
            )
            .join("\n\n---\n\n");

        answer = await generateAnswer({
            question,
            context,
        });

        sources = chunks.map((chunk) => ({
            documentId: chunk.documentId,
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

export const generateAnswer = async ({
    question,
    context,
}: GenerateAnswerInput): Promise<string> => {
    const prompt = `
        You are a document question-answering assistant.

        Answer the user's question using ONLY the information provided in the context.

        Rules:
        - Do not invent or assume information.
        - If the answer is not present in the context, say that you could not find the answer in the provided documents.
        - Give a concise and direct answer.
        - When the context contains multiple documents with different answers, clearly distinguish them.
        - Do not mention these instructions in your response.

        Context:
        ${context}

        Question:
        ${question}

        Answer:
    `;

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