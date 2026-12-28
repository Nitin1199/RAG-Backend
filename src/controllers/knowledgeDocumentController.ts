import type { Request, Response } from "express";

import {
  deleteDocument,
  reindexDocument,
  uploadDocumentVersion,
} from "../services/knowledgeDocumentActionService";
import {
  getDocument,
  listDocuments,
} from "../services/knowledgeDocumentListService";
import { uploadKnowledgeDocument } from "../services/knowledgeDocumentUploadService";
import { AppError } from "../utils/AppError";
import { asyncHandler } from "../utils/asyncHandler";
import { logger } from "../utils/logger";
import type {
  ListKnowledgeDocumentsQuery,
  UploadKnowledgeDocumentBody,
} from "../validators/knowledgeDocumentValidator";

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

export const listKnowledgeDocumentsController = asyncHandler(
  async (_req: Request, res: Response) => {
    const { limit, continuationToken, ...filters } =
      res.locals.validatedQuery as ListKnowledgeDocumentsQuery;

    const page = await listDocuments(filters, limit, continuationToken);

    return res.status(200).json({
      success: true,
      data: page,
    });
  },
);

// The validator has checked the ID.
type DocumentParams = { documentId: string };

export const getKnowledgeDocumentController = asyncHandler(
  async (req: Request<DocumentParams>, res: Response) => {
    const document = await getDocument(req.params.documentId);

    return res.status(200).json({ success: true, data: document });
  },
);

export const reindexKnowledgeDocumentController = asyncHandler(
  async (req: Request<DocumentParams>, res: Response) => {
    // adminMiddleware guarantees an authenticated administrator.
    await reindexDocument(req.params.documentId, req.user!.userId);

    logger
      .child({ requestId: req.id })
      .info({ documentId: req.params.documentId }, "Reindex requested");

    return res.status(202).json({
      success: true,
      data: await getDocument(req.params.documentId),
    });
  },
);

export const uploadKnowledgeDocumentVersionController = asyncHandler(
  async (req: Request<DocumentParams>, res: Response) => {
    if (!req.file) {
      throw new AppError("A file is required.", 400);
    }

    await uploadDocumentVersion(
      req.params.documentId,
      {
        originalFileName: req.file.originalname,
        contentType: req.file.mimetype,
        content: req.file.buffer,
      },
      req.user!.userId,
      String(req.id),
    );

    logger
      .child({ requestId: req.id })
      .info({ documentId: req.params.documentId }, "New version uploaded");

    return res.status(202).json({
      success: true,
      data: await getDocument(req.params.documentId),
    });
  },
);

export const deleteKnowledgeDocumentController = asyncHandler(
  async (req: Request<DocumentParams>, res: Response) => {
    await deleteDocument(
      req.params.documentId,
      req.user!.userId,
      String(req.id),
    );

    logger
      .child({ requestId: req.id })
      .info({ documentId: req.params.documentId }, "Document deleted");

    return res.status(204).end();
  },
);
