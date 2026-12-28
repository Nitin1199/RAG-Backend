import type { Request, Response } from "express";

import { uploadKnowledgeDocument } from "../services/knowledgeDocumentUploadService";
import { AppError } from "../utils/AppError";
import { asyncHandler } from "../utils/asyncHandler";
import { logger } from "../utils/logger";
import type { UploadKnowledgeDocumentBody } from "../validators/knowledgeDocumentValidator";

export const uploadKnowledgeDocumentController = asyncHandler(
  async (req: Request, res: Response) => {
    if (!req.file) {
      throw new AppError("A file is required.", 400);
    }

    const document = await uploadKnowledgeDocument(
      req.body as UploadKnowledgeDocumentBody,
      {
        originalFileName: req.file.originalname,
        contentType: req.file.mimetype,
        content: req.file.buffer,
      },
      // adminMiddleware guarantees an authenticated administrator.
      req.user!.userId,
      String(req.id),
    );

    logger
      .child({ requestId: req.id })
      .info({ documentId: document.documentId }, "Knowledge document uploaded");

    return res.status(202).json({
      success: true,
      data: document,
    });
  },
);
