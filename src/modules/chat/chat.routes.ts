import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware.js";
import { validate } from "../../middleware/validate.middleware.js";
import { authLimiter } from "../../middleware/rateLimit.middleware.js";
import { chatQuestionValidation } from "./chat.validation.js";
import { chatAnswerController } from "./chat.controller.js";

const router = Router();
router.use(authMiddleware);

router.post("/answer", authLimiter, validate(chatQuestionValidation), chatAnswerController);

export default router;