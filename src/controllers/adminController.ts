import type { Request, Response } from "express";

import type { CatalogType } from "../interfaces/accessCatalog";
import {
  createEntry,
  deleteEntry,
  listAccessOptions,
  listCatalog,
  updateEntry,
} from "../services/accessCatalogService";
import {
  activatePendingUser,
  deactivateActiveUser,
  listUsersByStatus,
  reactivateDeactivatedUser,
  updateActiveUserAccess,
} from "../services/adminService";
import { asyncHandler } from "../utils/asyncHandler";
import { logger } from "../utils/logger";
import type {
  ActivateUserBody,
  CreateCatalogEntryBody,
  ListUsersQuery,
  UpdateCatalogEntryBody,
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

export const listAccessOptionsController = asyncHandler(
  async (_req: Request, res: Response) => {
    const options = await listAccessOptions();

    return res.status(200).json({
      success: true,
      data: options,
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

export const updateUserAccessController = asyncHandler(
  async (req: Request<{ userId: string }>, res: Response) => {
    const user = await updateActiveUserAccess(
      req.params.userId,
      req.body as ActivateUserBody,
      // adminMiddleware guarantees an authenticated administrator.
      req.user!.userId,
      String(req.id),
    );

    logger.child({ requestId: req.id }).info("User access updated");

    return res.status(200).json({
      success: true,
      data: user,
    });
  },
);

// The validator has turned the path segment into a CatalogType.
type CatalogParams = { type: CatalogType };
type EntryParams = CatalogParams & { id: string };

export const listCatalogController = asyncHandler(
  async (req: Request<CatalogParams>, res: Response) => {
    const items = await listCatalog(req.params.type);

    return res.status(200).json({
      success: true,
      data: { items },
    });
  },
);

export const createCatalogEntryController = asyncHandler(
  async (req: Request<CatalogParams>, res: Response) => {
    const entry = await createEntry(
      req.params.type,
      req.body as CreateCatalogEntryBody,
      req.user!.userId,
    );

    logger
      .child({ requestId: req.id })
      .info({ type: req.params.type, id: entry.id }, "Catalog entry created");

    return res.status(201).json({
      success: true,
      data: entry,
    });
  },
);

export const updateCatalogEntryController = asyncHandler(
  async (req: Request<EntryParams>, res: Response) => {
    const entry = await updateEntry(
      req.params.type,
      req.params.id,
      req.body as UpdateCatalogEntryBody,
      req.user!.userId,
    );

    logger
      .child({ requestId: req.id })
      .info({ type: req.params.type, id: entry.id }, "Catalog entry updated");

    return res.status(200).json({
      success: true,
      data: entry,
    });
  },
);

export const deleteCatalogEntryController = asyncHandler(
  async (req: Request<EntryParams>, res: Response) => {
    await deleteEntry(req.params.type, req.params.id);

    logger
      .child({ requestId: req.id })
      .info(
        { type: req.params.type, id: req.params.id },
        "Catalog entry deleted",
      );

    return res.status(204).end();
  },
);
