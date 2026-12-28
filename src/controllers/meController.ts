import type { Request, Response } from "express";

import { accessLabels, loadCatalog } from "../services/accessCatalogService";
import { patchProfile } from "../services/userRepository";
import { asyncHandler } from "../utils/asyncHandler";
import { AppError } from "../utils/AppError";
import type { UpdateProfileBody } from "../validators/meValidator";

// The signed-in user's own authorization attributes, as loaded from Cosmos DB.
export const meController = asyncHandler(
  async (req: Request, res: Response) => {
    if (!req.user) {
      throw new AppError("User authentication required.", 401);
    }

    const { userId, businessUnit, isEmployee, accessGroups, roles, name, email } =
      req.user;

    return res.status(200).json({
      success: true,
      data: {
        userId,
        businessUnit,
        isEmployee,
        accessGroups,
        roles,
        profile: { name, email },
        ...accessLabels(await loadCatalog(), { businessUnit, accessGroups }),
      },
    });
  },
);

// Self-declared: shown to people, never used to decide access.
export const updateProfileController = asyncHandler(
  async (req: Request, res: Response) => {
    if (!req.user) {
      throw new AppError("User authentication required.", 401);
    }

    const profile = req.body as UpdateProfileBody;

    await patchProfile(req.user.userId, profile);

    return res.status(200).json({ success: true, data: profile });
  },
);
