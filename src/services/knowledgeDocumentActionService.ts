// What an administrator can do to a stored document: process it again, replace
// its file, or delete it. The worker does the processing.
import type { KnowledgeDocument } from "../interfaces/knowledgeDocument";
import {
  findKnowledgeDocumentById,
  requeueKnowledgeDocument,
  updateKnowledgeDocumentStatus,
  type KnowledgeDocumentStatusChange,
} from "../repositories/knowledgeDocumentRepository";
import { AppError } from "../utils/AppError";
import { logger } from "../utils/logger";
import { documentFileSchema } from "../validators/documentFileValidator";
import { assertDocumentAccess } from "./accessCatalogService";
import {
  deleteDocumentBlob,
  uploadDocumentBlob,
} from "./blobStorageService";
import type { UploadedFile } from "./knowledgeDocumentUploadService";
import { deleteDocumentChunks } from "./searchDocumentService";

const changedMeanwhile = () =>
  new AppError("The document changed meanwhile. Try again.", 409);

async function findDocument(documentId: string): Promise<KnowledgeDocument> {
  const document = await findKnowledgeDocumentById(documentId);

  if (!document) {
    throw new AppError("Document not found.", 404);
  }

  return document;
}

// A document that can be queued again. Its catalog values are checked now, as
// the worker would otherwise fail on them later.
async function findRequeueable(documentId: string) {
  const document = await findDocument(documentId);

  if (document.status !== "INDEXED" && document.status !== "FAILED") {
    throw new AppError(
      `Only an indexed or failed document can be processed again; this one is ${document.status}.`,
      409,
    );
  }

  await assertDocumentAccess(document);

  return document;
}

export async function reindexDocument(documentId: string, userId: string) {
  const document = await findRequeueable(documentId);

  if (!(await requeueKnowledgeDocument(document, userId))) {
    throw changedMeanwhile();
  }
}

export async function uploadDocumentVersion(
  documentId: string,
  file: UploadedFile,
  userId: string,
  requestId: string,
) {
  const parsed = documentFileSchema.safeParse(file);

  if (!parsed.success) {
    throw new AppError(parsed.error.issues[0]!.message, 400);
  }

  const document = await findRequeueable(documentId);
  const version = document.version + 1;
  // Never overwrites: of two uploads at once, the second gets 409 here.
  const blob = await uploadDocumentBlob({ documentId, version, ...file });

  try {
    const saved = await requeueKnowledgeDocument(document, userId, {
      version,
      originalFileName: parsed.data.originalFileName,
      ...blob,
      uploadedBy: userId,
      versionUploadedAt: new Date().toISOString(),
      previousVersions: [
        ...(document.previousVersions ?? []),
        {
          version: document.version,
          originalFileName: document.originalFileName,
          blobName: document.blobName,
          contentType: document.contentType,
          fileSizeBytes: document.fileSizeBytes,
          contentHash: document.contentHash,
          uploadedBy: document.uploadedBy,
          uploadedAt: document.versionUploadedAt ?? document.createdAt,
          status: document.status,
          chunkCount: document.status === "INDEXED" ? document.chunkCount : 0,
          ...(document.indexingStartedAt && {
            indexingStartedAt: document.indexingStartedAt,
          }),
          ...(document.indexedAt && { indexedAt: document.indexedAt }),
          ...(document.failedAt && { failedAt: document.failedAt }),
          ...(document.errorMessage && {
            errorMessage: document.errorMessage,
          }),
        },
      ],
    });

    if (!saved) throw changedMeanwhile();
  } catch (error) {
    await discardBlob(documentId, blob.blobName, requestId);
    throw error;
  }
}

// Removes the file of a version that was not recorded. A write can fail after it
// happened, so the record is read first.
async function discardBlob(
  documentId: string,
  blobName: string,
  requestId: string,
) {
  try {
    const stored = await findKnowledgeDocumentById(documentId);

    if (stored?.blobName === blobName) return;

    await deleteDocumentBlob(blobName);
  } catch (error) {
    logger.child({ requestId, documentId, blobName }).error(
      {
        event: "orphaned_document_blob",
        errorName: error instanceof Error ? error.name : undefined,
      },
      "[Upload] Blob cleanup failed; delete the blob manually",
    );
  }
}

async function changeStatus(
  document: KnowledgeDocument,
  change: KnowledgeDocumentStatusChange,
  userId: string,
) {
  const updated = await updateKnowledgeDocumentStatus(document, change, userId);

  if (!updated) throw changedMeanwhile();

  return updated;
}

/**
 * Removes a document from search and storage, keeping its record as DELETED.
 * If it fails part-way the document stays DELETING, and can be deleted again.
 */
export async function deleteDocument(
  documentId: string,
  userId: string,
  requestId: string,
) {
  let document = await findDocument(documentId);

  if (document.status === "DELETED") {
    throw new AppError("The document is already deleted.", 409);
  }

  if (document.status === "PROCESSING") {
    throw new AppError(
      "The document is being processed. Delete it when that has finished.",
      409,
    );
  }

  if (document.status !== "DELETING") {
    document = await changeStatus(document, { status: "DELETING" }, userId);
  }

  // Named as well as searched for: new chunks take a moment to be found.
  const versions = document.previousVersions ?? [];
  const chunkCount = Math.max(
    document.chunkCount,
    ...versions.map((version) => version.chunkCount),
  );

  try {
    await deleteDocumentChunks(documentId, {
      knownIds: Array.from(
        { length: chunkCount },
        (_, index) => `${documentId}-${index}`,
      ),
    });
  } catch (error) {
    logger.child({ requestId, documentId }).error(
      {
        event: "search_cleanup_failed",
        errorName: error instanceof Error ? error.name : undefined,
      },
      "[Delete] Could not remove the chunks",
    );

    throw new AppError(
      "The document could not be removed from search. Delete it again.",
      503,
    );
  }

  for (const { blobName } of [document, ...versions]) {
    await deleteDocumentBlob(blobName);
  }

  await changeStatus(document, { status: "DELETED" }, userId);
}
