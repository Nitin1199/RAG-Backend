import type {
  KnowledgeDocument,
  KnowledgeDocumentStatusEntry,
} from "../interfaces/knowledgeDocument";

// Keeps a record from growing without limit; the oldest entries go first.
export const MAX_STATUS_HISTORY = 200;

/**
 * Every status change of a document, oldest first. A record written before the
 * history was kept has it rebuilt from the times it does have.
 */
export function statusHistory(
  document: KnowledgeDocument,
): KnowledgeDocumentStatusEntry[] {
  if (document.statusHistory) return document.statusHistory;

  const entries: KnowledgeDocumentStatusEntry[] = [];
  const add = (
    status: KnowledgeDocumentStatusEntry["status"],
    at: string | undefined,
    version: number,
    rest: Partial<KnowledgeDocumentStatusEntry> = {},
  ) => {
    if (at) entries.push({ status, at, version, ...rest });
  };

  const current = {
    ...document,
    uploadedAt: document.versionUploadedAt ?? document.createdAt,
  };

  for (const run of [...(document.previousVersions ?? []), current]) {
    add("PENDING", run.uploadedAt, run.version, {
      by: run.uploadedBy,
      event: run.version > 1 ? "new-version" : "uploaded",
    });
    if (run === current) {
      add("PENDING", document.queuedAt, run.version, { event: "reindex" });
    }
    add("PROCESSING", run.indexingStartedAt, run.version);
    add("INDEXED", run.indexedAt, run.version);
    add("FAILED", run.failedAt, run.version, {
      ...(run.errorMessage && { errorMessage: run.errorMessage }),
    });
  }

  add("DELETED", document.deletedAt, document.version, {
    ...(document.deletedBy && { by: document.deletedBy }),
  });

  // The current status, if none of the times above says when it began.
  if (entries.at(-1)?.status !== document.status) {
    add(document.status, document.updatedAt, document.version);
  }

  return entries;
}

export function addStatus(
  document: KnowledgeDocument,
  entry: KnowledgeDocumentStatusEntry,
): KnowledgeDocumentStatusEntry[] {
  return [...statusHistory(document), entry].slice(-MAX_STATUS_HISTORY);
}
