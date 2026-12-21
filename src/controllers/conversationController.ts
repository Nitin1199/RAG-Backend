import type { Request, Response } from "express";

import {
  createConversation,
  getConversation,
  deleteConversation,
  listConversations,
} from "../services/conversationService";

import type { ListConversationsQuery } from "../validators/chatValidator";

import { asyncHandler } from "../utils/asyncHandler";
import { AppError } from "../utils/AppError";

export const createConversationController = asyncHandler(
  async (req: Request, res: Response) => {
    const userContext = req.user;

    if (!userContext) {
      throw new AppError("User authentication required.", 401);
    }

    const conversation = await createConversation(
      userContext.userId,
    );

    return res.status(201).json({
      success: true,
      data: {
        conversationId: conversation.id,
      },
    });
  },
);

export const listConversationsController = asyncHandler(
  async (req: Request, res: Response) => {
    const userContext = req.user;

    if (!userContext) {
      throw new AppError("User authentication required.", 401);
    }

    // Parsed by validateRequest(listConversationsSchema). The owner always
    // comes from req.user, never from the query string.
    const { limit, continuationToken } =
      res.locals.validatedQuery as ListConversationsQuery;

    const page = await listConversations(
      userContext.userId,
      limit,
      continuationToken,
    );

    return res.status(200).json({
      success: true,
      data: page,
    });
  },
);

export const getConversationController = asyncHandler(
  async (req: Request<{ id: string }>, res: Response) => {
    const userContext = req.user;

    if (!userContext) {
      throw new AppError("User authentication required.", 401);
    }

    const conversation = await getConversation(
      req.params.id,
      userContext.userId,
    );

    if (!conversation) {
      throw new AppError("Conversation not found.", 404);
    }

    return res.status(200).json({
      success: true,
      data: conversation,
    });
  },
);

export const deleteConversationController = asyncHandler(
  async (req: Request<{ id: string }>, res: Response) => {
    const userContext = req.user;

    if (!userContext) {
      throw new AppError("User authentication required.", 401);
    }

    const deleted = await deleteConversation(
      req.params.id,
      userContext.userId,
    );

    if (!deleted) {
      throw new AppError("Conversation not found.", 404);
    }

    return res.status(200).json({
      success: true,
      message: "Conversation deleted successfully.",
    });
  },
);