import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware.js";
import { validate } from "../../middleware/validate.middleware.js";
import { authLimiter } from "../../middleware/rateLimit.middleware.js";
import { documentUploadSchema } from "./document.validation.js";
import {
    uploadDocumentController,
    getDocumentsController,
    getDocumentStatusController,
    deleteDocumentController,
} from "./document.controller.js";

const router = Router();
router.use(authMiddleware);

router.post("/upload-documents", authLimiter, validate(documentUploadSchema), uploadDocumentController);
router.get("/", getDocumentsController);
router.get("/:id/status", getDocumentStatusController);
router.delete("/:id", deleteDocumentController);

export default router;