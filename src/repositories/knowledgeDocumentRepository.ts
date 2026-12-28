import { createHash } from "crypto";

import { ErrorResponse, type PatchOperation } from "@azure/cosmos";

import { knowledgeDocumentsContainer } from "../config/cosmos";
import type {
  KnowledgeDocument,
  KnowledgeDocumentAccessLevel,
  KnowledgeDocumentStatus,
} from "../interfaces/knowledgeDocument";
import { AppError } from "../utils/AppError";
import {
  fetchNonEmptyPage,
  openScopedPageToken,
  sealPageToken,
} from "../utils/pageToken";

export type NewKnowledgeDocument = Omit<KnowledgeDocument, "id" | "_etag">;

// The only fields `updateKnowledgeDocument` writes. Lifecycle and file fields
// are deliberately absent.
const METADATA_FIELDS = [
  "title",
  "description",
  "businessUnit",
  "accessLevel",
  "accessGroups",
] as const;

export type KnowledgeDocumentMetadata = Partial<
  Pick<KnowledgeDocument, (typeof METADATA_FIELDS)[number]>
>;

// Each target status with the data that goes with it.
export type KnowledgeDocumentStatusChange =
  | { status: "PROCESSING" }
  | { status: "INDEXED"; chunkCount: number }
  | { status: "FAILED"; errorMessage: string }
  | { status: "DELETING" }
  | { status: "DELETED" };

const STATUS_TRANSITIONS: Record<
  KnowledgeDocumentStatus,
  readonly KnowledgeDocumentStatus[]
> = {
  PENDING: ["PROCESSING", "DELETING"],
  // Not deletable until ingestion finishes or is marked failed, so that it
  // cannot keep adding chunks to a document that is being removed.
  PROCESSING: ["INDEXED", "FAILED"],
  INDEXED: ["PROCESSING", "DELETING"],
  FAILED: ["PROCESSING", "DELETING"],
  DELETING: ["DELETED"],
  DELETED: [],
};

export interface KnowledgeDocumentFilters {
  businessUnit?: string;
  status?: KnowledgeDocumentStatus;
  accessLevel?: KnowledgeDocumentAccessLevel;
  // Case-insensitive match on part of the title or original file name.
  search?: string;
}

// Fails with 409 if the ID is already used.
export async function createKnowledgeDocument(
  document: NewKnowledgeDocument,
): Promise<KnowledgeDocument> {
  // Drops system properties if the caller copied them from another record.
  const fields = Object.fromEntries(
    Object.entries(document).filter(([key]) => !key.startsWith("_")),
  ) as NewKnowledgeDocument;

  const { resource } =
    await knowledgeDocumentsContainer.items.create<KnowledgeDocument>({
      ...fields,
      id: fields.documentId,
    });

  if (!resource) {
    throw new Error("Failed to create knowledge document.");
  }

  return resource;
}

export async function findKnowledgeDocumentById(
  documentId: string,
): Promise<KnowledgeDocument | null> {
  try {
    const { resource } = await knowledgeDocumentsContainer
      .item(documentId, documentId)
      .read<KnowledgeDocument>();

    return resource ?? null;
  } catch (error) {
    if (error instanceof ErrorResponse && error.code === 404) {
      return null;
    }

    throw error;
  }
}

/**
 * One page of documents, newest first.
 *
 * The query is cross-partition by necessity (the container is partitioned by
 * `/documentId`), so a page can hold fewer than `limit` documents, or none,
 * while more exist; only a null token means the list is finished.
 */
export async function listKnowledgeDocuments(
  filters: KnowledgeDocumentFilters,
  limit: number,
  continuationToken?: string,
): Promise<{
  documents: KnowledgeDocument[];
  continuationToken: string | null;
}> {
  const { businessUnit, status, accessLevel } = filters;
  const search = filters.search?.trim();

  const conditions: string[] = [];
  const parameters: { name: string; value: string }[] = [];
  const filter = (condition: string, name: string, value?: string) => {
    if (!value) return;

    conditions.push(condition);
    parameters.push({ name, value });
  };

  filter("c.businessUnit = @businessUnit", "@businessUnit", businessUnit);
  filter("c.status = @status", "@status", status);
  filter("c.accessLevel = @accessLevel", "@accessLevel", accessLevel);
  filter(
    "(CONTAINS(c.title, @search, true) OR CONTAINS(c.originalFileName, @search, true))",
    "@search",
    search,
  );

  // A continuation token only resumes the query, with the filters, it came from.
  const scope = `knowledge-documents:${createHash("sha256")
    .update(JSON.stringify([businessUnit, status, accessLevel, search]))
    .digest("base64url")}`;

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const iterator = knowledgeDocumentsContainer.items.query<KnowledgeDocument>(
    {
      query: `SELECT * FROM c ${where} ORDER BY c.createdAt DESC`,
      parameters,
    },
    {
      enableQueryControl: true,
      maxItemCount: limit,
      ...(continuationToken && {
        continuationToken: openScopedPageToken(continuationToken, scope),
      }),
    },
  );

  const response = await fetchNonEmptyPage(iterator);

  return {
    documents: response.resources ?? [],
    continuationToken:
      iterator.hasMoreResults() && response.continuationToken
        ? sealPageToken(`${scope}:${response.continuationToken}`)
        : null,
  };
}

// Writes only if the document is unchanged since `previous` was read. Returns
// null if it was changed or removed, so the caller must read it again.
async function patchDocument(
  previous: KnowledgeDocument,
  operations: PatchOperation[],
): Promise<KnowledgeDocument | null> {
  // Without an ETag the write could silently overwrite a newer version.
  if (!previous._etag) {
    throw new Error("Knowledge document has no ETag.");
  }

  try {
    const { resource } = await knowledgeDocumentsContainer
      .item(previous.documentId, previous.documentId)
      .patch<KnowledgeDocument>(
        { operations },
        { accessCondition: { type: "IfMatch", condition: previous._etag } },
      );

    if (!resource) {
      throw new Error("Failed to update knowledge document.");
    }

    return resource;
  } catch (error) {
    if (
      error instanceof ErrorResponse &&
      (error.code === 412 || error.code === 404)
    ) {
      return null;
    }

    throw error;
  }
}

const set = (field: keyof KnowledgeDocument, value: unknown): PatchOperation => ({
  op: "set",
  path: `/${field}`,
  value,
});

export async function updateKnowledgeDocument(
  previous: KnowledgeDocument,
  changes: KnowledgeDocumentMetadata,
  updatedBy: string,
): Promise<KnowledgeDocument | null> {
  if (previous.status === "DELETING" || previous.status === "DELETED") {
    throw new AppError("A deleted document cannot be changed.", 409);
  }

  // At most 7 operations; Cosmos DB allows 10 per patch.
  return patchDocument(previous, [
    ...METADATA_FIELDS.filter((field) => changes[field] !== undefined).map(
      (field) => set(field, changes[field]),
    ),
    set("updatedBy", updatedBy),
    set("updatedAt", new Date().toISOString()),
  ]);
}

export async function updateKnowledgeDocumentStatus(
  previous: KnowledgeDocument,
  change: KnowledgeDocumentStatusChange,
  updatedBy: string,
): Promise<KnowledgeDocument | null> {
  if (!STATUS_TRANSITIONS[previous.status].includes(change.status)) {
    throw new AppError(
      `A ${previous.status} document cannot become ${change.status}.`,
      409,
    );
  }

  const now = new Date().toISOString();
  const operations: PatchOperation[] = [
    set("status", change.status),
    set("updatedBy", updatedBy),
    set("updatedAt", now),
  ];

  switch (change.status) {
    case "PROCESSING":
      operations.push(
        set("processingStartedAt", now),
        set("attemptCount", previous.attemptCount + 1),
      );
      break;
    case "INDEXED":
      operations.push(
        set("chunkCount", change.chunkCount),
        set("indexedAt", now),
      );
      break;
    case "FAILED":
      operations.push(set("errorMessage", change.errorMessage));
      break;
    case "DELETING":
      operations.push(set("deletedBy", updatedBy));
      break;
    case "DELETED":
      operations.push(set("deletedAt", now));
      break;
  }

  // An error from an earlier attempt no longer applies.
  if (change.status !== "FAILED" && previous.errorMessage !== undefined) {
    operations.push({ op: "remove", path: "/errorMessage" });
  }

  return patchDocument(previous, operations);
}

// Physical removal, for internal cleanup only. Normal deletion goes through the
// DELETING and DELETED statuses. Returns false if there was nothing to remove.
export async function deleteKnowledgeDocumentRecord(
  documentId: string,
): Promise<boolean> {
  try {
    await knowledgeDocumentsContainer.item(documentId, documentId).delete();

    return true;
  } catch (error) {
    if (error instanceof ErrorResponse && error.code === 404) {
      return false;
    }

    throw error;
  }
}
