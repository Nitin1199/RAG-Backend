import type { Request, Response, NextFunction } from "express";

export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  // pino-http types req.id as string | number | object; genReqId always yields a string.
  res.setHeader("X-Request-ID", String(req.id));
  next();
}