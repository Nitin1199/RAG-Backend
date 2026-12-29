// Turns an uploaded document into search chunks. Independent of HTTP.
//
// A claim is the PROCESSING status together with the `attemptCount` and
// `processingStartedAt` written by its owner. Every write is conditional on the
// ETag, and the index is only changed by a worker that still holds the claim.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { documentProcessingConfig } from "../config/documentProcessing";
import type { KnowledgeDocument } from "../interfaces/knowledgeDocument";
import {
  findKnowledgeDocumentById,
  findKnowledgeDocumentIdsToProcess,
  renewKnowledgeDocumentClaim,
  updateKnowledgeDocumentStatus,
} from "../repositories/knowledgeDocumentRepository";
import { AppError } from "../utils/AppError";
import { logger } from "../utils/logger";
import { documentFileSchema } from "../validators/documentFileValidator";
import { downloadDocumentBlob } from "./blobStorageService";
import { chunkDocument } from "./chunkingService";
import {
  extractDocument,
  requiresAnalysis,
} from "./documentExtractionService";
import {
  ingestDocument,
  type IngestionStage,
} from "./documentIngestionService";
import { deleteDocumentChunks } from "./searchDocumentService";

export const PROCESSING_ACTOR = "system:document-worker";

const MAX_WRITE_ATTEMPTS = 3;

export type ProcessingOutcome =
  | "indexed"
  | "failed"
  // Not eligible, or claimed by another worker.
  | "skipped"
  // The claim was lost, or the result could not be recorded.
  | "abandoned"
  // Returned to PENDING because the worker is stopping.
  | "released";

class ClaimLostError extends Error {
  override name = "ClaimLostError";

  constructor(readonly latest: KnowledgeDocument | null) {
    super("The processing claim was lost.");
  }
}

class ShutdownError extends Error {
  override name = "ShutdownError";
}

// Its message is written here, so it is safe to store.
class ProcessingError extends Error {
  override name = "ProcessingError";
}

const isStale = (document: KnowledgeDocument) =>
  !document.processingStartedAt ||
  Date.parse(document.processingStartedAt) <
    Date.now() - documentProcessingConfig.staleTimeoutMs;

export function findDocumentsToProcess(limit: number): Promise<string[]> {
  return findKnowledgeDocumentIdsToProcess(
    new Date(
      Date.now() - documentProcessingConfig.staleTimeoutMs,
    ).toISOString(),
    limit,
  );
}

// Only names and status codes: SDK messages can carry URLs, requests or content.
function errorSummary(error: unknown) {
  const { name, statusCode, status, code } = (error ?? {}) as Record<
    string,
    unknown
  >;

  return {
    errorName: typeof name === "string" ? name : "UnknownError",
    errorStatus: [statusCode, status, code].find(
      (value) => typeof value === "number",
    ),
  };
}

function failureMessage(error: unknown, stage: string): string {
  // Messages of these two are written by this application.
  if (error instanceof ProcessingError || error instanceof AppError) {
    return `${stage}: ${error.message}`;
  }

  const { errorName, errorStatus } = errorSummary(error);

  return `${stage} failed (${errorName}${errorStatus ? `, status ${errorStatus}` : ""}).`;
}

// The values copied into every chunk.
const indexedMetadata = (document: KnowledgeDocument) => [
  document.title,
  document.businessUnit,
  document.accessLevel,
  document.accessGroups,
];

async function downloadFile(document: KnowledgeDocument): Promise<Buffer> {
  const blob = await downloadDocumentBlob(document.blobName);
  const parsed = documentFileSchema.safeParse({
    originalFileName: document.originalFileName,
    contentType: blob.contentType,
    content: blob.content,
  });

  if (!parsed.success) {
    throw new ProcessingError(parsed.error.issues[0]!.message);
  }

  if (
    createHash("sha256").update(blob.content).digest("hex") !==
    document.contentHash
  ) {
    throw new ProcessingError("The stored file does not match the upload.");
  }

  return blob.content;
}

// Returns false if chunks may be left in the index.
async function removeChunks(
  documentId: string,
  knownIds: string[],
): Promise<boolean> {
  try {
    await deleteDocumentChunks(documentId, { knownIds });

    return true;
  } catch (error) {
    logger.error(
      { event: "search_cleanup_failed", documentId, ...errorSummary(error) },
      "[Processing] Chunks may still be searchable; delete them manually",
    );

    return false;
  }
}

// The work done under one claim.
function claimedRun(claimed: KnowledgeDocument, signal?: AbortSignal) {
  const { documentId } = claimed;
  const log = logger.child({ documentId, attempt: claimed.attemptCount });
  const renewAfterMs = documentProcessingConfig.staleTimeoutMs / 4;
  let current = claimed;
  let renewedAt = Date.now();
  let stage = "Download";
  // Lets cleanup delete chunks that the index does not show yet.
  let chunkIds: string[] = [];

  const owns = (latest: KnowledgeDocument) =>
    latest.status === "PROCESSING" &&
    latest.attemptCount === current.attemptCount &&
    latest.processingStartedAt === current.processingStartedAt;

  // Writes under the claim. A conflict from an unrelated edit is retried.
  async function write(
    change: (
      document: KnowledgeDocument,
    ) => Promise<KnowledgeDocument | null>,
  ) {
    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
      const updated = await change(current);

      if (updated) {
        current = updated;
        return;
      }

      const latest = await findKnowledgeDocumentById(documentId);

      if (!latest || !owns(latest)) throw new ClaimLostError(latest);

      current = latest;
    }

    throw new ClaimLostError(current);
  }

  async function renew(options?: { clearIndex: boolean }) {
    await write((document) =>
      renewKnowledgeDocumentClaim(document, PROCESSING_ACTOR, options),
    );
    renewedAt = Date.now();
  }

  async function checkpoint(next: IngestionStage) {
    if (next === "embedding") {
      stage = "Embedding";

      // Only here: the index is still untouched.
      if (signal?.aborted) throw new ShutdownError();
      if (Date.now() - renewedAt >= renewAfterMs) await renew();
    } else if (next === "indexing") {
      // From here the chunks of an earlier run are gone or going.
      await renew({ clearIndex: true });
      stage = "Indexing";
    } else {
      try {
        await renew();
      } catch (error) {
        // Cleanup goes ahead unless the claim is known to be lost.
        if (error instanceof ClaimLostError) throw error;
      }
    }
  }

  // Another owner's chunks are left alone. A deleted document's are removed.
  async function abandon(
    latest: KnowledgeDocument | null,
  ): Promise<ProcessingOutcome> {
    log.warn({ status: latest?.status }, "[Processing] Claim lost");

    if (
      !latest ||
      latest.status === "DELETING" ||
      latest.status === "DELETED"
    ) {
      await removeChunks(documentId, chunkIds);
    }

    return "abandoned";
  }

  async function fail(error: unknown): Promise<ProcessingOutcome> {
    log.error(
      { stage, ...errorSummary(error) },
      "[Processing] Document processing failed",
    );

    try {
      // Cleanup is only safe while the claim is held.
      await renew();

      // Still set only if the index has not been touched since it was built.
      const kept = current.indexedVersion;
      const cleaned =
        kept !== undefined || (await removeChunks(documentId, chunkIds));
      let note = "";

      if (kept === current.version) {
        note = " The earlier index is still searchable.";
      } else if (kept !== undefined) {
        note = ` Version ${kept} is still searchable.`;
      } else if (!cleaned) {
        note = " Search cleanup also failed: chunks may still be searchable.";
      }

      const errorMessage = failureMessage(error, stage) + note;

      await write((document) =>
        updateKnowledgeDocumentStatus(
          document,
          {
            status: "FAILED",
            errorMessage,
            ...(kept === undefined && cleaned && { chunkCount: 0 }),
          },
          PROCESSING_ACTOR,
        ),
      );

      return "failed";
    } catch (writeError) {
      if (writeError instanceof ClaimLostError) {
        return abandon(writeError.latest);
      }

      // Stays PROCESSING, and is recovered as stale.
      log.error(
        errorSummary(writeError),
        "[Processing] Could not record the failure",
      );

      return "abandoned";
    }
  }

  async function release(): Promise<ProcessingOutcome> {
    try {
      await write((document) =>
        updateKnowledgeDocumentStatus(
          document,
          { status: "PENDING" },
          PROCESSING_ACTOR,
        ),
      );

      return "released";
    } catch (error) {
      log.warn(errorSummary(error), "[Processing] Could not release the claim");

      return "abandoned";
    }
  }

  async function extract(content: Buffer) {
    const { originalFileName } = claimed;

    if (requiresAnalysis(originalFileName)) {
      stage = "Extraction";
      // Analysis can take minutes, so it starts with a fresh claim.
      await renew();
    }

    try {
      return await extractDocument(originalFileName, content, { signal });
    } catch (error) {
      // Stopped while waiting for the analysis, not a failure of the document.
      if (signal?.aborted) throw new ShutdownError();
      throw error;
    }
  }

  async function run(): Promise<ProcessingOutcome> {
    try {
      if (signal?.aborted) throw new ShutdownError();

      const extracted = await extract(await downloadFile(current));
      const { title, businessUnit, accessLevel, accessGroups } = claimed;

      chunkIds = chunkDocument(
        extracted,
        documentId,
        title,
        businessUnit,
        accessLevel,
        accessGroups,
      ).map((chunk) => chunk.id);

      stage = "Validation";
      const result = await ingestDocument(
        documentId,
        title,
        extracted,
        businessUnit,
        accessLevel,
        accessGroups,
        { checkpoint },
      );

      stage = "Saving the result";
      await write(async (document) => {
        // The chunks would carry the old values, including who may read them.
        if (
          !isDeepStrictEqual(
            indexedMetadata(document),
            indexedMetadata(claimed),
          )
        ) {
          throw new ProcessingError(
            "The document details changed during processing.",
          );
        }

        return updateKnowledgeDocumentStatus(
          document,
          { status: "INDEXED", chunkCount: result.uploadedChunks },
          PROCESSING_ACTOR,
        );
      });

      log.info(
        { chunkCount: result.uploadedChunks },
        "[Processing] Document indexed",
      );

      return "indexed";
    } catch (error) {
      if (error instanceof ClaimLostError) return abandon(error.latest);
      if (error instanceof ShutdownError) return release();

      return fail(error);
    }
  }

  // For a stale claim with no attempts left.
  const giveUp = () =>
    fail(new ProcessingError("Maximum processing attempts reached."));

  return { run, giveUp };
}

/**
 * Processes one document if it is PENDING, or PROCESSING with a stale claim.
 * Failures of the processing itself are recorded on the document; this only
 * throws if the document cannot be read or claimed.
 */
export async function processKnowledgeDocument(
  documentId: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<ProcessingOutcome> {
  const document = await findKnowledgeDocumentById(documentId);

  if (
    !document ||
    !(
      document.status === "PENDING" ||
      (document.status === "PROCESSING" && isStale(document))
    ) ||
    signal?.aborted
  ) {
    return "skipped";
  }

  const exhausted =
    document.attemptCount >= documentProcessingConfig.maxAttempts;

  if (exhausted && document.status === "PENDING") {
    const failed = await updateKnowledgeDocumentStatus(
      document,
      {
        status: "FAILED",
        errorMessage: "Maximum processing attempts reached.",
      },
      PROCESSING_ACTOR,
    );

    return failed ? "failed" : "skipped";
  }

  if (exhausted) {
    // Renewing first stops the old worker from touching the index.
    const held = await renewKnowledgeDocumentClaim(document, PROCESSING_ACTOR);

    return held ? claimedRun(held, signal).giveUp() : "skipped";
  }

  const claimed = await updateKnowledgeDocumentStatus(
    document,
    { status: "PROCESSING" },
    PROCESSING_ACTOR,
  );

  return claimed ? claimedRun(claimed, signal).run() : "skipped";
}
