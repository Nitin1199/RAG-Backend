// The administrator's view of the uploaded documents. Read only.
import type { KnowledgeDocument } from "../interfaces/knowledgeDocument";
import {
  findKnowledgeDocumentById,
  listKnowledgeDocuments,
  type KnowledgeDocumentFilters,
} from "../repositories/knowledgeDocumentRepository";
import { AppError } from "../utils/AppError";
import { accessLabels, loadCatalog, type Catalog } from "./accessCatalogService";
import { findUserById } from "./userRepository";

// Names of the uploaders, each read once. Empty if unknown.
async function uploaderNames(uploaders: string[]) {
  const ids = [...new Set(uploaders)];

  return new Map(
    await Promise.all(
      ids.map(async (id) => [id, (await findUserById(id))?.name ?? ""] as const),
    ),
  );
}

// Explicit field list: the blob name, content hash and Cosmos metadata stay
// internal.
function toView(
  document: KnowledgeDocument,
  catalog: Catalog,
  names: Map<string, string>,
) {
  return {
    documentId: document.documentId,
    title: document.title,
    description: document.description,
    originalFileName: document.originalFileName,
    fileSizeBytes: document.fileSizeBytes,
    businessUnit: document.businessUnit,
    accessLevel: document.accessLevel,
    accessGroups: document.accessGroups,
    ...accessLabels(catalog, document),
    status: document.status,
    version: document.version,
    // The version chat answers from, or null if none is in the index.
    searchableVersion:
      document.status === "DELETING" || document.status === "DELETED"
        ? null
        : (document.indexedVersion ??
          (document.status === "INDEXED" ? document.version : null)),
    chunkCount: document.chunkCount,
    uploadedBy: document.uploadedBy,
    uploadedByName: names.get(document.uploadedBy) ?? "",
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    versionUploadedAt: document.versionUploadedAt ?? document.createdAt,
    queuedAt: document.queuedAt ?? null,
    indexingStartedAt: document.indexingStartedAt ?? null,
    processingStartedAt: document.processingStartedAt ?? null,
    indexedAt: document.indexedAt ?? null,
    failedAt: document.failedAt ?? null,
    deletedAt: document.deletedAt ?? null,
    // Written by this application, without internal details.
    errorMessage: document.errorMessage ?? null,
  };
}

export async function listDocuments(
  filters: KnowledgeDocumentFilters,
  limit: number,
  continuationToken?: string,
) {
  const page = await listKnowledgeDocuments(filters, limit, continuationToken);
  const [catalog, names] = await Promise.all([
    loadCatalog(),
    uploaderNames(page.documents.map((document) => document.uploadedBy)),
  ]);

  return {
    items: page.documents.map((document) => toView(document, catalog, names)),
    continuationToken: page.continuationToken,
  };
}

// One document with its earlier versions, newest first.
export async function getDocument(documentId: string) {
  const document = await findKnowledgeDocumentById(documentId);

  if (!document) {
    throw new AppError("Document not found.", 404);
  }

  const previous = [...(document.previousVersions ?? [])].reverse();
  const [catalog, names] = await Promise.all([
    loadCatalog(),
    uploaderNames(
      [document, ...previous].map((version) => version.uploadedBy),
    ),
  ]);

  return {
    ...toView(document, catalog, names),
    previousVersions: previous.map((version) => ({
      version: version.version,
      originalFileName: version.originalFileName,
      fileSizeBytes: version.fileSizeBytes,
      uploadedBy: version.uploadedBy,
      uploadedByName: names.get(version.uploadedBy) ?? "",
      uploadedAt: version.uploadedAt,
      status: version.status,
      chunkCount: version.chunkCount,
      indexingStartedAt: version.indexingStartedAt ?? null,
      indexedAt: version.indexedAt ?? null,
      failedAt: version.failedAt ?? null,
      errorMessage: version.errorMessage ?? null,
    })),
  };
}
