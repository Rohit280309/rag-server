import type { Request, Response } from "express"
import { ApiResponse } from "../../utils/apiResponse.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { documentUploadService } from "./document.service.js";

export const uploadDocumentController = asyncHandler(async (req: Request, res: Response) => {
    const result = await documentUploadService(req.body!, req?.user)

    res.status(201).json(new ApiResponse(true, "Document upload link generated", result));
})