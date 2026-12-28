// Writes to the search index: batched upload and deletion by document.
import { setTimeout as sleep } from "node:timers/promises";

import { AzureKeyCredential } from "@azure/core-auth";
import { SearchClient, type IndexingResult } from "@azure/search-documents";

import { config } from "../config/env";
import { logger } from "../utils/logger";
import { escapeODataValue } from "../utils/odata";
import type { SearchDocument } from "./vectorSearchService";

// Azure AI Search limits for one indexing request. The size limit is 16 MB;
// this stays under it in either unit.
export const MAX_BATCH_DOCUMENTS = 1000;
export const MAX_BATCH_BYTES = 16_000_000;

// The service rejects a larger `skip`.
const MAX_SKIP = 100_000;
const PAGE_SIZE = 1000;

const MAX_DELETE_ATTEMPTS = 5;

const searchClient = new SearchClient<SearchDocument>(
  config.azureSearchEndpoint,
  config.azureSearchIndex,
  new AzureKeyCredential(config.azureSearchAdminKey),
);

export class SearchIndexingError extends Error {
  override name = "SearchIndexingError";
}

export class SearchDeletionError extends Error {
  override name = "SearchDeletionError";
}

// Size of one action in the request body, including its separating comma.
const actionBytes = (document: SearchDocument) =>
  Buffer.byteLength(
    JSON.stringify({ "@search.action": "upload", ...document }),
  ) + 1;

export function createUploadBatches(
  documents: SearchDocument[],
): SearchDocument[][] {
  const envelopeBytes = Buffer.byteLength('{"value":[]}');
  const batches: SearchDocument[][] = [];
  let batch: SearchDocument[] = [];
  let bytes = envelopeBytes;

  for (const document of documents) {
    const size = actionBytes(document);

    if (envelopeBytes + size > MAX_BATCH_BYTES) {
      throw new SearchIndexingError(
        `Chunk "${document.id}" is too large to index.`,
      );
    }

    if (
      batch.length === MAX_BATCH_DOCUMENTS ||
      bytes + size > MAX_BATCH_BYTES
    ) {
      batches.push(batch);
      batch = [];
      bytes = envelopeBytes;
    }

    batch.push(document);
    bytes += size;
  }

  if (batch.length > 0) batches.push(batch);

  return batches;
}

// The keys of a request that the service did not confirm. A partial failure
// does not throw, so each key needs its own successful result.
function unconfirmed(keys: string[], results: IndexingResult[]) {
  const succeeded = new Set(
    results.filter((result) => result.succeeded).map((result) => result.key),
  );

  return keys.filter((key) => !succeeded.has(key));
}

// Stops at the first batch that is not fully indexed. Chunks from earlier
// batches stay in the index: the caller must remove them.
export async function uploadChunks(documents: SearchDocument[]): Promise<void> {
  const batches = createUploadBatches(documents);

  for (const [index, batch] of batches.entries()) {
    const position = `batch ${index + 1} of ${batches.length}`;
    let results: IndexingResult[];

    try {
      ({ results } = await searchClient.uploadDocuments(batch));
    } catch (error) {
      throw new SearchIndexingError(`Indexing ${position} failed.`, {
        cause: error,
      });
    }

    const failed = unconfirmed(
      batch.map((document) => document.id),
      results,
    );

    if (failed.length > 0) {
      const reasons = new Set(
        results
          .filter((result) => !result.succeeded)
          .map((result) => result.errorMessage ?? "no reason given"),
      );

      throw new SearchIndexingError(
        `${failed.length} of ${batch.length} chunks were not indexed in ` +
          `${position}: ${[...reasons].slice(0, 3).join("; ") || "no result returned"}`,
      );
    }
  }
}

async function findChunkIds(documentId: string): Promise<string[]> {
  const ids = new Set<string>();

  for (let skip = 0; skip <= MAX_SKIP; skip += PAGE_SIZE) {
    const { results } = await searchClient.search("*", {
      filter: `documentId eq '${escapeODataValue(documentId)}'`,
      select: ["id", "documentId"],
      top: PAGE_SIZE,
      skip,
    });
    let received = 0;

    for await (const { document } of results) {
      received++;

      // Never delete on the filter's word alone.
      if (document.documentId === documentId) ids.add(document.id);
    }

    if (received < PAGE_SIZE) break;
  }

  return [...ids];
}

// Tries every batch and returns the keys that were not deleted.
async function deleteKeys(keys: string[]) {
  const failed: string[] = [];
  let lastError: unknown;

  for (let i = 0; i < keys.length; i += MAX_BATCH_DOCUMENTS) {
    const batch = keys.slice(i, i + MAX_BATCH_DOCUMENTS);

    try {
      const { results } = await searchClient.deleteDocuments("id", batch);

      failed.push(...unconfirmed(batch, results));
    } catch (error) {
      lastError = error;
      failed.push(...batch);
    }
  }

  return { failed, lastError };
}

/**
 * Removes every chunk of one document, and returns how many keys were deleted.
 * Resolves only when all deletions succeeded and a search finds no chunk left;
 * otherwise throws SearchDeletionError. Safe to run again.
 *
 * `knownIds` are deleted whether or not a search finds them yet: the index can
 * take a few seconds to show newly uploaded chunks.
 */
export async function deleteDocumentChunks(
  documentId: string,
  {
    knownIds = [],
    retryDelayMs = 500,
  }: { knownIds?: string[]; retryDelayMs?: number } = {},
): Promise<number> {
  if (!documentId.trim()) {
    throw new Error("Document ID is required.");
  }

  const seen = new Set<string>();
  let pending = [
    ...new Set([...knownIds, ...(await findChunkIds(documentId))]),
  ];
  let lastError: unknown;

  for (let attempt = 1; pending.length > 0; attempt++) {
    pending.forEach((id) => seen.add(id));

    const deletion = await deleteKeys(pending);
    lastError = deletion.lastError ?? lastError;

    // Also finds chunks that paging missed, and ones the index still shows.
    pending = [
      ...new Set([...deletion.failed, ...(await findChunkIds(documentId))]),
    ];

    if (pending.length === 0) break;

    if (attempt === MAX_DELETE_ATTEMPTS) {
      throw new SearchDeletionError(
        `${pending.length} chunks of document "${documentId}" could not be ` +
          `confirmed as deleted.`,
        { cause: lastError },
      );
    }

    logger.warn(
      { documentId, remaining: pending.length, attempt },
      "[Search] Chunk deletion incomplete, retrying",
    );
    await sleep(retryDelayMs * 2 ** (attempt - 1));
  }

  return seen.size;
}
