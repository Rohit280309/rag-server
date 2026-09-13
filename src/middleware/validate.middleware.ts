import type { Request, Response, NextFunction } from "express";
import { ZodError, type ZodSchema } from "zod";

export const validate =
  (schema: ZodSchema) =>
  (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = schema.parse(req.body);
      req.body = data;

      next();
    } catch (error) {
      if (error instanceof ZodError) {
       const formattedErrors = Object.fromEntries(
        error.issues.map((err) => [err.path.join("."), err.message])
      );

        return res.status(400).json({
          message: "Validation error",
          errors: formattedErrors,
        });
      }

      return res.status(400).json({
        message: "Invalid request",
      });
    }
  };