import { z } from "zod";

export const chatQuestionValidation = z.object({
    question: z.string().min(1, "Question cannot be empty"),
    chatId: z.string().uuid().optional(),
    documentId: z.string().uuid().optional(),
    documentIds: z.array(z.string().uuid()).optional(),
});

export const createChatValidation = z.object({
    title: z.string().min(1).max(120).optional(),
    documentId: z.string().uuid().optional(),
    documentIds: z.array(z.string().uuid()).optional(),
});

export const attachDocumentValidation = z.object({
    documentId: z.string().uuid("Invalid document ID"),
});