
import app from "./app";
import { initializeCosmos } from "./config/initializeCosmos";
import { retryPendingAudits } from "./services/auditService";
import {
  startKnowledgeDocumentWorker,
  stopKnowledgeDocumentWorker,
} from "./workers/knowledgeDocumentWorker";
import { logger } from "./utils/logger";

const PORT = Number(process.env.PORT) || 3000;
const AUDIT_RETRY_INTERVAL_MS = 5 * 60 * 1000;
const SHUTDOWN_TIMEOUT_MS = 30 * 1000;

async function startServer() {
  try {
    await initializeCosmos();

    void retryPendingAudits();
    setInterval(() => void retryPendingAudits(), AUDIT_RETRY_INTERVAL_MS).unref();

    const server = app.listen(PORT, () => {
      logger.info({ port: PORT }, "Server started");
      // Not if a shutdown signal arrived while starting.
      if (!shuttingDown) startKnowledgeDocumentWorker();
    });
    return server;
  } catch (error) {
    logger.fatal({ err: error }, "Server startup failed");
    process.exit(1);
  }
}

let shuttingDown = false;
const serverPromise = startServer();

// Graceful shutdown
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info({ signal }, "Shutdown signal received, closing server");

  // A document still being processed is recovered as stale after a restart.
  setTimeout(() => {
    logger.warn("Shutdown timed out, exiting");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  const server = await serverPromise;

  await Promise.all([
    stopKnowledgeDocumentWorker(),
    new Promise<void>((resolve) => server.close(() => resolve())),
  ]);

  logger.info("HTTP server and document worker stopped");
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
