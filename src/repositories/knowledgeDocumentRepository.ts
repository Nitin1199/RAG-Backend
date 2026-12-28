import { createHash } from "crypto";

import { ErrorResponse, type PatchOperation } from "@azure/cosmos";

import { knowledgeDocumentsContainer } from "../config/cosmos";
import type { CatalogType } from "../interfaces/accessCatalog";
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
import { addStatus } from "../utils/statusHistory";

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
  // Releases a claim without using up the attempt.
  | { status: "PENDING" }
  | { status: "PROCESSING" }
  | { status: "INDEXED"; chunkCount: number }
  // `chunkCount` is given when the index was cleared.
  | { status: "FAILED"; errorMessage: string; chunkCount?: number }
  | { status: "DELETING" }
  | { status: "DELETED" };

const STATUS_TRANSITIONS: Record<
  KnowledgeDocumentStatus,
  readonly KnowledgeDocumentStatus[]
> = {
  PENDING: ["PROCESSING", "FAILED", "DELETING"],
  // Not deletable until ingestion finishes or is marked failed, so that it
  // cannot keep adding chunks to a document that is being removed.
  // PROCESSING again is the reclaim of a stale claim, and PENDING its release.
  PROCESSING: ["PENDING", "PROCESSING", "INDEXED", "FAILED"],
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
      statusHistory: [
        {
          status: fields.status,
          at: fields.createdAt,
          version: fields.version,
          by: fields.uploadedBy,
          event: "uploaded",
        },
      ],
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
  // Deleted documents are listed only when asked for.
  if (!status) conditions.push('c.status != "DELETED"');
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
    set(
      "statusHistory",
      addStatus(previous, {
        status: change.status,
        at: now,
        version: previous.version,
        by: updatedBy,
        ...(change.status === "PENDING" && { event: "released" }),
        ...(change.status === "FAILED" && {
          errorMessage: change.errorMessage,
        }),
      }),
    ),
  ];

  switch (change.status) {
    case "PENDING":
      operations.push(
        set("attemptCount", Math.max(0, previous.attemptCount - 1)),
      );
      break;
    case "PROCESSING":
      operations.push(
        set("processingStartedAt", now),
        set("indexingStartedAt", now),
        set("attemptCount", previous.attemptCount + 1),
      );
      break;
    case "INDEXED":
      operations.push(
        set("chunkCount", change.chunkCount),
        set("indexedAt", now),
        set("indexedVersion", previous.version),
      );
      break;
    case "FAILED":
      operations.push(
        set("errorMessage", change.errorMessage),
        set("failedAt", now),
      );
      if (change.chunkCount !== undefined) {
        operations.push(set("chunkCount", change.chunkCount));
      }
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

  // Only a document being processed has a claim time.
  if (
    change.status !== "PROCESSING" &&
    previous.processingStartedAt !== undefined
  ) {
    operations.push({ op: "remove", path: "/processingStartedAt" });
  }

  return patchDocument(previous, operations);
}

// Moves the claim time forward, so that a live worker is not taken for a stale
// one. Null means the record changed since it was read.
export async function renewKnowledgeDocumentClaim(
  previous: KnowledgeDocument,
  updatedBy: string,
  // Records that the chunks in the index are about to be replaced.
  { clearIndex = false }: { clearIndex?: boolean } = {},
): Promise<KnowledgeDocument | null> {
  if (previous.status !== "PROCESSING") {
    throw new AppError("Only a document being processed has a claim.", 409);
  }

  const now = new Date().toISOString();

  const operations: PatchOperation[] = [
    set("processingStartedAt", now),
    set("updatedBy", updatedBy),
    set("updatedAt", now),
  ];

  if (clearIndex) {
    operations.push(set("chunkCount", 0));
    if (previous.indexedVersion !== undefined) {
      operations.push({ op: "remove", path: "/indexedVersion" });
    }
  }

  return patchDocument(previous, operations);
}

// The fields a new version replaces.
export type KnowledgeDocumentNewVersion = Pick<
  KnowledgeDocument,
  | "version"
  | "originalFileName"
  | "blobName"
  | "contentType"
  | "fileSizeBytes"
  | "contentHash"
  | "uploadedBy"
  | "versionUploadedAt"
  | "previousVersions"
>;

// Puts a finished document back to PENDING, with a new file if one is given.
// Writes the whole record, as a patch allows too few operations. Returns null if
// it changed since it was read.
export async function requeueKnowledgeDocument(
  previous: KnowledgeDocument,
  updatedBy: string,
  newVersion?: KnowledgeDocumentNewVersion,
): Promise<KnowledgeDocument | null> {
  if (previous.status !== "INDEXED" && previous.status !== "FAILED") {
    throw new AppError(
      `A ${previous.status} document cannot be processed again.`,
      409,
    );
  }

  if (!previous._etag) {
    throw new Error("Knowledge document has no ETag.");
  }

  const {
    _etag,
    errorMessage: _error,
    failedAt: _failed,
    indexedAt: _indexed,
    indexingStartedAt: _started,
    processingStartedAt: _claimed,
    queuedAt: _queued,
    ...kept
  } = previous;

  const now = new Date().toISOString();
  const next: KnowledgeDocument = {
    ...kept,
    // Records indexed before this field existed.
    ...(previous.status === "INDEXED" && {
      indexedVersion: previous.indexedVersion ?? previous.version,
    }),
    // A new version is queued when it is uploaded.
    ...(newVersion ?? { queuedAt: now }),
    status: "PENDING",
    attemptCount: 0,
    updatedBy,
    updatedAt: now,
    statusHistory: addStatus(previous, {
      status: "PENDING",
      at: now,
      version: newVersion?.version ?? previous.version,
      by: updatedBy,
      event: newVersion ? "new-version" : "reindex",
    }),
  };

  try {
    const { resource } = await knowledgeDocumentsContainer
      .item(previous.documentId, previous.documentId)
      .replace<KnowledgeDocument>(next, {
        accessCondition: { type: "IfMatch", condition: _etag },
      });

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

// Pending documents, and processing ones whose claim is older than
// `staleBefore`, oldest first.
export async function findKnowledgeDocumentIdsToProcess(
  staleBefore: string,
  limit: number,
): Promise<string[]> {
  const { resources } = await knowledgeDocumentsContainer.items
    .query<{ documentId: string }>({
      query:
        `SELECT TOP @limit c.documentId FROM c WHERE c.status = "PENDING" ` +
        `OR (c.status = "PROCESSING" AND (NOT IS_DEFINED(c.processingStartedAt) ` +
        `OR c.processingStartedAt < @staleBefore)) ORDER BY c.createdAt ASC`,
      parameters: [
        { name: "@limit", value: limit },
        { name: "@staleBefore", value: staleBefore },
      ],
    })
    .fetchAll();

  return resources.map((resource) => resource.documentId);
}

// Every document that is not DELETED still needs its catalog values.
export async function countKnowledgeDocumentsWith(
  type: CatalogType,
  id: string,
): Promise<number> {
  const holds =
    type === "businessUnit"
      ? "c.businessUnit = @id"
      : "ARRAY_CONTAINS(c.accessGroups, @id)";

  const { resources } = await knowledgeDocumentsContainer.items
    .query<number>({
      query: `SELECT VALUE COUNT(1) FROM c WHERE c.status != "DELETED" AND ${holds}`,
      parameters: [{ name: "@id", value: id }],
    })
    .fetchAll();

  // Unknown must not read as unused.
  if (resources[0] === undefined) {
    throw new Error("Cosmos DB returned no count.");
  }

  return resources[0];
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
