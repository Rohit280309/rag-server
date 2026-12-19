import type { Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiResponse } from "../../utils/apiResponse.js";
import { ApiError } from "../../utils/apiError.js";
import { getUserUsageSummary } from "../../services/usage.service.js";
import { usageQuerySchema } from "./usage.validation.js";

export const getUsageSummaryController = asyncHandler(
    async (req: Request, res: Response) => {
        const parsed = usageQuerySchema.safeParse(req.query);
        if (!parsed.success) {
            throw new ApiError(400, "Invalid usage query parameters");
        }

        const { days, from, to } = parsed.data;
        if (from && to && from > to) {
            throw new ApiError(400, "'from' date must be before 'to' date");
        }

        const summary = await getUserUsageSummary(req.user.id, {
            days,
            from,
            to,
        });

        res.status(200).json(
            new ApiResponse(true, "Token usage retrieved successfully", summary)
        );
    }
);
