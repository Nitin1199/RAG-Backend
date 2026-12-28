// The administrator's view of the uploaded documents. Read only.
import type { KnowledgeDocument } from "../interfaces/knowledgeDocument";
import {
  listKnowledgeDocuments,
  type KnowledgeDocumentFilters,
} from "../repositories/knowledgeDocumentRepository";
import { accessLabels, loadCatalog, type Catalog } from "./accessCatalogService";
import { findUserById } from "./userRepository";

// Names of the uploaders, each read once. Empty if unknown.
async function uploaderNames(documents: KnowledgeDocument[]) {
  const ids = [...new Set(documents.map((document) => document.uploadedBy))];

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
    chunkCount: document.chunkCount,
    uploadedBy: document.uploadedBy,
    uploadedByName: names.get(document.uploadedBy) ?? "",
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    processingStartedAt: document.processingStartedAt ?? null,
    indexedAt: document.indexedAt ?? null,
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
    uploaderNames(page.documents),
  ]);

  return {
    items: page.documents.map((document) => toView(document, catalog, names)),
    continuationToken: page.continuationToken,
  };
}
