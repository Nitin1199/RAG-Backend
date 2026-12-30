import type { Request, Response } from "express";

import { askQuestion } from "../services/ragService";
import { getConversation } from "../services/conversationService";
import { asyncHandler } from "../utils/asyncHandler";
import { AppError } from "../utils/AppError";

export const chatController = asyncHandler(
  async (req: Request, res: Response) => {
    const { question, conversationId, idempotencyKey } = req.body;

    const userContext = req.user;

    if (!userContext) {
      throw new AppError("User authentication required.", 401);
    }

    if (typeof question !== "string" || !question.trim()) {
      throw new AppError("A valid question is required.", 400);
    }

    // Verify that the conversation belongs to the current user.
    if (conversationId) {
      const conversation = await getConversation(
        conversationId,
        userContext.userId,
      );

      if (!conversation) {
        throw new AppError("Conversation not found.", 404);
      }
    }

    const response = await askQuestion(
      question,
      userContext,
      conversationId,
      String(req.id),
      idempotencyKey,
    );

    return res.status(200).json({
      success: true,
      data: response,
    });
  },
);