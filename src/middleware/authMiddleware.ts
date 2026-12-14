import type { Request, Response, NextFunction } from "express";

import type { UserContext } from "../interfaces/userContext";

declare global {
  namespace Express {
    interface Request {
      user?: UserContext;
    }
  }
}

export function mockAuthMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction
) {
  // Mock authenticated user.
  // Replace this with verified authentication later.

  req.user = {
    userId: "user-001",
    businessUnit: "Engineering",
    isEmployee: true,
    accessGroups: [
      "engineering-team",
      "ai-project",
    ],
  };

  next();
}
