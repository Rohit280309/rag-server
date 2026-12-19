import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware.js";
import { getUsageSummaryController } from "./usage.controller.js";

const router = Router();
router.use(authMiddleware);

router.get("/", getUsageSummaryController);

export default router;
