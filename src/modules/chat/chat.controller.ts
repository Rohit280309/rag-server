import { asyncHandler } from "../../utils/asyncHandler.js";
import type { Request, Response } from "express";
import { chatAnswerService } from "./chat.service.js";
import { ApiResponse } from "../../utils/apiResponse.js";

export const chatAnswerController = async (req: Request, res: Response) => {
    const result = await chatAnswerService(req.body.question, req.user);
    res.status(200).json(new ApiResponse(true, req.body.question, result));
};