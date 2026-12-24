import express from "express";
import cors from "cors";
import helmet from "helmet";

import adminRoutes from "./routes/adminRoutes";
import chatRoutes from "./routes/chatRoutes";
import conversationRoutes from "./routes/conversationRoutes";
import meRoutes from "./routes/meRoutes";
import { adminMiddleware } from "./middleware/adminMiddleware";
import { auth0Middleware } from "./middleware/authMiddleware";
import { errorMiddleware } from "./middleware/errorMiddleware";
import { notFoundMiddleware } from "./middleware/notFoundMiddleware";
import { requestLogger } from "./middleware/requestLogger";
import { requestIdMiddleware } from "./middleware/requestIdMiddleware";

const app = express();

// Security headers
app.use(helmet());

// CORS configuration
app.use(
  cors({
    origin: process.env.CLIENT_ORIGIN || "http://localhost:5173",
    methods: ["GET", "POST", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

// Parse incoming JSON requests
app.use(express.json({ limit: "1mb" }));

app.use(requestLogger);
app.use(requestIdMiddleware);

// Basic health check
app.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "RAG API is running",
    timestamp: new Date().toISOString(),
  });
});

// API routes will be registered here in the next step.
// Mock authentication for local learning.
// Apply before protected API routes.
app.use("/api", auth0Middleware);

app.use("/api/admin", adminMiddleware, adminRoutes);
app.use("/api/me", meRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/conversations", conversationRoutes);

// Always register the error handler after routes.
app.use(notFoundMiddleware);
app.use(errorMiddleware);

export default app;
