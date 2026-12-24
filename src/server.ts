
import app from "./app";
import { initializeCosmos } from "./config/initializeCosmos";
import { retryPendingAudits } from "./services/auditService";
import { logger } from "./utils/logger";

const PORT = Number(process.env.PORT) || 3000;
const AUDIT_RETRY_INTERVAL_MS = 5 * 60 * 1000;

async function startServer() {
  try {
    await initializeCosmos();

    void retryPendingAudits();
    setInterval(() => void retryPendingAudits(), AUDIT_RETRY_INTERVAL_MS).unref();

    const server = app.listen(PORT, () => {
      logger.info({ port: PORT }, "Server started");
    });
    return server;
  } catch (error) {
    logger.fatal({ err: error }, "Server startup failed");
    process.exit(1);
  }
}

const serverPromise = startServer();

// Graceful shutdown
function shutdown(signal: string) {
  logger.info({ signal }, "Shutdown signal received, closing server");

  serverPromise.then((server) => {
    server.close(() => {
      logger.info("HTTP server closed");
      process.exit(0);
    });
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
