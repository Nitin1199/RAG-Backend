import type { Request, Response, NextFunction } from "express";
import { AppError } from "../utils/AppError";
import { logger } from "../utils/logger";
import { redactPath } from "../utils/redactPath";

// Set by express.json() for a bad request body (invalid JSON, too large, ...).
// Such errors carry the body, and their messages can quote it.
function bodyErrorStatus(error: Error): number | undefined {
  const { type, status } = error as { type?: unknown; status?: unknown };

  return typeof type === "string" &&
    typeof status === "number" &&
    status >= 400 &&
    status < 500
    ? status
    : undefined;
}

// Allowlist: errors can also carry request bodies, headers and documents.
function toLogError(error: Error) {
  const { name, message, stack } = error;
  const { code, type } = error as { code?: unknown; type?: unknown };

  return bodyErrorStatus(error)
    ? { name, type }
    : { name, message, stack, code };
}

export function errorMiddleware(
  error: Error,
  req: Request,
  res: Response,
  next: NextFunction,
) {
  let statusCode = 500;
  let message = "Internal server error.";

  const bodyStatus = bodyErrorStatus(error);

  if (bodyStatus) {
    statusCode = bodyStatus;
    message = "Invalid request body.";
  } else if (error instanceof AppError) {
    statusCode = error.statusCode;
    message = error.isOperational ? error.message : "Internal server error.";
  }

  const logData = {
    requestId: req.id,
    method: req.method,
    path: redactPath(req.originalUrl),
    statusCode,
    err: toLogError(error),
  };

  if (statusCode >= 500) {
    logger.error(logData, "Request failed");
  } else {
    logger.warn(logData, "Request failed");
  }

  if (res.headersSent) {
    return next(error);
  }

  res.status(statusCode).json({
    success: false,
    message,
    errors: [],
  });
}
