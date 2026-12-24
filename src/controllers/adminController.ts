import type { Request, Response } from "express";

import {
  activatePendingUser,
  listPendingUsers,
} from "../services/adminService";
import { asyncHandler } from "../utils/asyncHandler";
import { logger } from "../utils/logger";
import type {
  ActivateUserBody,
  ListUsersQuery,
} from "../validators/adminValidator";

export const listUsersController = asyncHandler(
  async (_req: Request, res: Response) => {
    const { limit, continuationToken } =
      res.locals.validatedQuery as ListUsersQuery;

    const page = await listPendingUsers(limit, continuationToken);

    return res.status(200).json({
      success: true,
      data: page,
    });
  },
);

export const activateUserController = asyncHandler(
  async (req: Request<{ userId: string }>, res: Response) => {
    const user = await activatePendingUser(
      req.params.userId,
      req.body as ActivateUserBody,
      // adminMiddleware guarantees an authenticated administrator.
      req.user!.userId,
      String(req.id),
    );

    logger.child({ requestId: req.id }).info("User activated");

    return res.status(200).json({
      success: true,
      data: user,
    });
  },
);
