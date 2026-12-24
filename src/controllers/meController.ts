import type { Request, Response } from "express";

import { asyncHandler } from "../utils/asyncHandler";
import { AppError } from "../utils/AppError";

// The signed-in user's own authorization attributes, as loaded from Cosmos DB.
export const meController = asyncHandler(
  async (req: Request, res: Response) => {
    if (!req.user) {
      throw new AppError("User authentication required.", 401);
    }

    const { userId, businessUnit, isEmployee, accessGroups, roles } = req.user;

    return res.status(200).json({
      success: true,
      data: { userId, businessUnit, isEmployee, accessGroups, roles },
    });
  },
);
