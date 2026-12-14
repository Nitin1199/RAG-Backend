import express from "express";
import cors from "cors";
import helmet from "helmet";

import chatRoutes from "./routes/chatRoutes";
import conversationRoutes from "./routes/conversationRoutes";
import { mockAuthMiddleware } from "./middleware/authMiddleware";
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
    methods: ["GET", "POST", "DELETE"],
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
app.use("/api", mockAuthMiddleware);

app.use("/api/chat", chatRoutes);
app.use("/api/conversations", conversationRoutes);

// Always register the error handler after routes.
app.use(notFoundMiddleware);
app.use(errorMiddleware);

export default app;
