import type { Request, Response } from "express";

import {
  activatePendingUser,
  deactivateActiveUser,
  listUsersByStatus,
  reactivateDeactivatedUser,
} from "../services/adminService";
import { asyncHandler } from "../utils/asyncHandler";
import { logger } from "../utils/logger";
import type {
  ActivateUserBody,
  ListUsersQuery,
} from "../validators/adminValidator";

export const listUsersController = asyncHandler(
  async (_req: Request, res: Response) => {
    const { status, limit, continuationToken } =
      res.locals.validatedQuery as ListUsersQuery;

    const page = await listUsersByStatus(status, limit, continuationToken);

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

export const deactivateUserController = asyncHandler(
  async (req: Request<{ userId: string }>, res: Response) => {
    const user = await deactivateActiveUser(
      req.params.userId,
      // adminMiddleware guarantees an authenticated administrator.
      req.user!.userId,
      String(req.id),
    );

    logger.child({ requestId: req.id }).info("User deactivated");

    return res.status(200).json({
      success: true,
      data: user,
    });
  },
);

export const reactivateUserController = asyncHandler(
  async (req: Request<{ userId: string }>, res: Response) => {
    const user = await reactivateDeactivatedUser(
      req.params.userId,
      req.body as ActivateUserBody,
      // adminMiddleware guarantees an authenticated administrator.
      req.user!.userId,
      String(req.id),
    );

    logger.child({ requestId: req.id }).info("User reactivated");

    return res.status(200).json({
      success: true,
      data: user,
    });
  },
);
