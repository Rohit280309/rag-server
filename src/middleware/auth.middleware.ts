import type { Request, Response, NextFunction } from "express";
import { verifyToken } from "../utils/jwt.js";
import { findUserById } from "../modules/auth/auth.repository.js";
import { logger } from "../config/logger.js";

export const authMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        message: "Unauthorized: No token provided",
      });
    }

    const token = authHeader.split(" ")[1];

    const decoded = verifyToken(token!) as {
      userId: string;
      email: string;
    };

    const user = await findUserById(decoded.userId!);

    if (!user) {  
      return res.status(401).json({
        message: "Unauthorized: User not found",
      });
    }

    // Attach full user
    req.user = user;

    next();
  } catch (error) {
    return res.status(401).json({
      message: "Unauthorized: Invalid token",
    });
  }
};