import { Router } from "express";
import { signup, login, refreshToken, getMe } from "./auth.controller.js";
import { authMiddleware } from "../../middleware/auth.middleware.js";
import { loginSchema, signupSchema, refreshTokenSchema } from "./auth.validation.js";
import { validate } from "../../middleware/validate.middleware.js";
import { authLimiter } from "../../middleware/rateLimit.middleware.js";

const router = Router();

router.post("/signup", authLimiter, validate(signupSchema), signup);
router.post("/login", authLimiter, validate(loginSchema), login);
router.post("/refresh", authLimiter, validate(refreshTokenSchema), refreshToken);
router.get("/me", authMiddleware, getMe);

export default router;