import type { Request, Response } from "express";
import { ApiResponse } from "../../utils/apiResponse.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import {
    documentUploadService,
    getDocumentsService,
    getDocumentStatusService,
    deleteDocumentService,
} from "./document.service.js";

export const uploadDocumentController = asyncHandler(async (req: Request, res: Response) => {
    const result = await documentUploadService(req.body!, req?.user);
    res.status(201).json(new ApiResponse(true, "Document upload link generated", result));
});

export const getDocumentsController = asyncHandler(async (req: Request, res: Response) => {
    const result = await getDocumentsService(req?.user);
    res.status(200).json(new ApiResponse(true, "Documents fetched successfully", result));
});

export const getDocumentStatusController = asyncHandler(async (req: Request, res: Response) => {
    const documentId = req.params.id as string;
    const result = await getDocumentStatusService(documentId, req?.user);
    res.status(200).json(new ApiResponse(true, "Document status fetched successfully", result));
});

export const deleteDocumentController = asyncHandler(async (req: Request, res: Response) => {
    const documentId = req.params.id as string;
    const result = await deleteDocumentService(documentId, req?.user);
    res.status(200).json(new ApiResponse(true, result.message, result));
});