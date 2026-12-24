import type { Request, Response, NextFunction } from "express";
import { AppError } from "../utils/AppError";
import { redactPath } from "../utils/redactPath";

export function notFoundMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  next(new AppError(
    `Route not found: ${req.method} ${redactPath(req.originalUrl)}`,
    404,
  ));
}