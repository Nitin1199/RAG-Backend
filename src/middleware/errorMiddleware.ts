import type { Request, Response, NextFunction } from "express";
import { AppError } from "../utils/AppError";
import { logger } from "../utils/logger";

export function errorMiddleware(
  error: Error,
  req: Request,
  res: Response,
  _next: NextFunction,
) {
  let statusCode = 500;
  let message = "Internal server error.";

  if (error instanceof AppError) {
    statusCode = error.statusCode;
    message = error.isOperational
      ? error.message
      : "Internal server error.";
  }

  // Log the full error on the server, not in the API response.
  // req.log is the pino-http child logger, so it already carries requestId.
  // Client errors (4xx) are warnings; everything else is an error.
  const level = statusCode >= 500 ? "error" : "warn";

  logger.error(
    {
      requestId: req.id,
      method: req.method,
      path: req.originalUrl,
      statusCode,
      err: error,
    },
    "Request failed",
  );

  if (res.headersSent) {
    return;
  }

  res.status(statusCode).json({
    success: false,
    message,
    errors: [],
  });
}