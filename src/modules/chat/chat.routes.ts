import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware.js";
import { validate } from "../../middleware/validate.middleware.js";
import { authLimiter } from "../../middleware/rateLimit.middleware.js";
import {
    chatQuestionValidation,
    createChatValidation,
    attachDocumentValidation,
} from "./chat.validation.js";
import {
    getUserChatsController,
    getChatDetailsController,
    createChatController,
    attachDocumentController,
    detachDocumentController,
    deleteChatController,
    chatAnswerController,
    chatAnswerStreamController,
} from "./chat.controller.js";

const router = Router();
router.use(authMiddleware);

router.get("/", getUserChatsController);
router.post("/", validate(createChatValidation), createChatController);
router.get("/:id", getChatDetailsController);
router.delete("/:id", deleteChatController);

router.post("/:id/documents", validate(attachDocumentValidation), attachDocumentController);
router.delete("/:id/documents/:documentId", detachDocumentController);

router.post("/answer", authLimiter, validate(chatQuestionValidation), chatAnswerController);
router.post("/answer-stream", authLimiter, validate(chatQuestionValidation), chatAnswerStreamController);

export default router;