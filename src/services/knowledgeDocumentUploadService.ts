// Stores an uploaded file and records it as PENDING. Processing is a later step.
import { randomUUID } from "node:crypto";

import { ErrorResponse } from "@azure/cosmos";

import type { KnowledgeDocument } from "../interfaces/knowledgeDocument";
import {
  createKnowledgeDocument,
  findKnowledgeDocumentById,
  type NewKnowledgeDocument,
} from "../repositories/knowledgeDocumentRepository";
import { AppError } from "../utils/AppError";
import { logger } from "../utils/logger";
import { documentFileSchema } from "../validators/documentFileValidator";
import type { UploadKnowledgeDocumentBody } from "../validators/knowledgeDocumentValidator";
import { assertDocumentAccess } from "./accessCatalogService";
import {
  deleteDocumentBlob,
  uploadDocumentBlob,
} from "./blobStorageService";

export interface UploadedFile {
  originalFileName: string;
  contentType: string; // as declared by the client
  content: Buffer;
}

// Cosmos errors can carry the document, so only these are logged.
function errorSummary(error: unknown) {
  return {
    errorName: error instanceof Error ? error.name : undefined,
    errorCode: error instanceof ErrorResponse ? error.code : undefined,
  };
}

// A create can fail after the write happened (a timeout, or a retry that finds
// its own record). Deleting the blob then would leave a record without a file.
async function findCreated(
  document: NewKnowledgeDocument,
): Promise<KnowledgeDocument | null> {
  try {
    const stored = await findKnowledgeDocumentById(document.documentId);

    return stored?.blobName === document.blobName &&
      stored.createdAt === document.createdAt
      ? stored
      : null;
  } catch {
    // Unknown: treated as not created.
    return null;
  }
}

async function createRecord(
  document: NewKnowledgeDocument,
  requestId: string,
): Promise<KnowledgeDocument> {
  try {
    return await createKnowledgeDocument(document);
  } catch (error) {
    const created = await findCreated(document);

    if (created) return created;

    const { documentId, blobName } = document;
    const log = logger.child({ requestId, documentId, blobName });

    log.error(
      errorSummary(error),
      "[Upload] Could not create the document record",
    );

    // The blob is new: an upload never overwrites an existing one.
    try {
      await deleteDocumentBlob(blobName);
    } catch (cleanupError) {
      log.error(
        { event: "orphaned_document_blob", ...errorSummary(cleanupError) },
        "[Upload] Blob cleanup failed; delete the blob manually",
      );
    }

    throw error instanceof ErrorResponse && error.code === 409
      ? new AppError("The document ID is already in use. Try again.", 409)
      : new AppError("The document could not be saved. Try again.", 503);
  }
}

export async function uploadKnowledgeDocument(
  metadata: UploadKnowledgeDocumentBody,
  file: UploadedFile,
  uploadedBy: string,
  requestId: string,
) {
  const parsed = documentFileSchema.safeParse(file);

  if (!parsed.success) {
    throw new AppError(parsed.error.issues[0]!.message, 400);
  }

  // The business unit and every group must exist and be active.
  await assertDocumentAccess(metadata);

  const documentId = randomUUID();
  const version = 1;
  const blob = await uploadDocumentBlob({ documentId, version, ...file });
  const now = new Date().toISOString();

  const document = await createRecord(
    {
      documentId,
      ...metadata,
      originalFileName: parsed.data.originalFileName,
      ...blob,
      status: "PENDING",
      version,
      chunkCount: 0,
      attemptCount: 0,
      uploadedBy,
      updatedBy: uploadedBy,
      createdAt: now,
      updatedAt: now,
    },
    requestId,
  );

  // Explicit field list: storage details and Cosmos metadata stay internal.
  return {
    documentId: document.documentId,
    title: document.title,
    businessUnit: document.businessUnit,
    accessLevel: document.accessLevel,
    status: document.status,
    version: document.version,
    chunkCount: document.chunkCount,
  };
}
