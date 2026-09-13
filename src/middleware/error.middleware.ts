import type { Request, Response, NextFunction } from "express";
import { ApiError } from "../utils/apiError.js";
import { logger } from "../config/logger.js";
import { ApiResponse } from "../utils/apiResponse.js";

export const errorMiddleware = (
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
) => {
  logger.error(err.message, err);

  if (err instanceof ApiError) {
    return res.status(err.statusCode).json(new ApiResponse(false, err.message));
  }

  return res.status(500).json(new ApiResponse(false, "Internal Server Error"));
};