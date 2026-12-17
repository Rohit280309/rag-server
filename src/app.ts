import express from "express";
import authRoutes from "./modules/auth/auth.routes.js";
import { errorMiddleware } from "./middleware/error.middleware.js";
import { apiLimiter } from "./middleware/rateLimit.middleware.js";
import cors from "cors";
import documentRoutes from "./modules/document/document.routes.js";
import chatRoutes from "./modules/chat/chat.routes.js";
import usageRoutes from "./modules/usage/usage.routes.js";

const app = express();

app.use(cors())
app.use(express.json());
app.use(apiLimiter);

app.use("/api/auth", authRoutes);
app.use("/api/document", documentRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/usage", usageRoutes);

app.use(errorMiddleware);

app.get("/", (req, res) => {
  res.send("API running 🚀");
});

export default app;