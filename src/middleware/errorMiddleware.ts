import type { Request, Response, NextFunction } from "express";
import { AppError } from "../utils/AppError";
import { logger } from "../utils/logger";

export function errorMiddleware(
  error: Error,
  req: Request,
  res: Response,
  next: NextFunction,
) {
  let statusCode = 500;
  let message = "Internal server error.";

  if (error instanceof AppError) {
    statusCode = error.statusCode;
    message = error.isOperational ? error.message : "Internal server error.";
  }

  const logData = {
    requestId: req.id,
    method: req.method,
    path: req.originalUrl,
    statusCode,
    err: error,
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
