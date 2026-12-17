import { asyncHandler } from "../../utils/asyncHandler.js";
import type { Request, Response } from "express";
import {
    getUserChatsService,
    getChatDetailsService,
    createChatService,
    attachDocumentService,
    detachDocumentService,
    deleteChatService,
    chatAnswerService,
    chatAnswerStreamService,
} from "./chat.service.js";
import { ApiResponse } from "../../utils/apiResponse.js";

export const getUserChatsController = asyncHandler(
    async (req: Request, res: Response) => {
        const chats = await getUserChatsService(req.user.id);
        res.status(200).json(new ApiResponse(true, "User chats retrieved successfully", chats));
    }
);

export const getChatDetailsController = asyncHandler(
    async (req: Request, res: Response) => {
        const chatId = req.params.id as string;
        const chat = await getChatDetailsService(chatId, req.user.id);
        res.status(200).json(new ApiResponse(true, "Chat details retrieved successfully", chat));
    }
);

export const createChatController = asyncHandler(
    async (req: Request, res: Response) => {
        const { title, documentId, documentIds } = req.body;
        const chat = await createChatService(req.user.id, title, documentId, documentIds);
        res.status(201).json(new ApiResponse(true, "Chat created successfully", chat));
    }
);

export const attachDocumentController = asyncHandler(
    async (req: Request, res: Response) => {
        const chatId = req.params.id as string;
        const { documentId } = req.body;
        const result = await attachDocumentService(chatId, documentId, req.user.id);
        res.status(200).json(new ApiResponse(true, "Document attached to chat successfully", result));
    }
);

export const detachDocumentController = asyncHandler(
    async (req: Request, res: Response) => {
        const chatId = req.params.id as string;
        const documentId = req.params.documentId as string;
        const result = await detachDocumentService(chatId, documentId, req.user.id);
        res.status(200).json(new ApiResponse(true, "Document detached from chat successfully", result));
    }
);

export const deleteChatController = asyncHandler(
    async (req: Request, res: Response) => {
        const chatId = req.params.id as string;
        const result = await deleteChatService(chatId, req.user.id);
        res.status(200).json(new ApiResponse(true, "Chat deleted successfully", result));
    }
);

export const chatAnswerController = asyncHandler(
    async (req: Request, res: Response) => {
        const { question, chatId, documentId, documentIds, timeZone } = req.body;
        const userTimeZone = (req.headers["x-user-timezone"] as string) || timeZone;
        const result = await chatAnswerService(
            question,
            req.user,
            chatId,
            documentId,
            userTimeZone,
            documentIds
        );
        res.status(200).json(new ApiResponse(true, "Answer generated successfully", result));
    }
);

export const chatAnswerStreamController = async (req: Request, res: Response) => {
    const { question, chatId, documentId, documentIds, timeZone } = req.body;
    const userTimeZone = (req.headers["x-user-timezone"] as string) || timeZone;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    try {
        const result = await chatAnswerStreamService(
            question,
            req.user,
            chatId,
            documentId,
            (chunkText) => {
                res.write(`data: ${JSON.stringify({ type: "chunk", text: chunkText })}\n\n`);
            },
            (meta) => {
                res.write(`data: ${JSON.stringify({ type: "meta", ...meta })}\n\n`);
            },
            userTimeZone,
            documentIds
        );
        if (result?.sources && result.sources.length > 0) {
            res.write(`data: ${JSON.stringify({ type: "sources", sources: result.sources })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({ type: "done" })}\n\n`);
        res.end();
    } catch (err: any) {
        res.write(`data: ${JSON.stringify({ type: "error", message: err?.message || "Generation error" })}\n\n`);
        res.end();
    }
};