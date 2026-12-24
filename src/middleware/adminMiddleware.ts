import type { Request, Response, NextFunction } from "express";

import { AppError } from "../utils/AppError";

// Must run after auth0Middleware. Roles come from the Cosmos DB profile, never
// from the request or the token.
export function adminMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  if (!req.user) {
    return next(new AppError("User authentication required.", 401));
  }

  if (!req.user.roles.includes("admin")) {
    return next(new AppError("Administrator access required.", 403));
  }

  next();
}
