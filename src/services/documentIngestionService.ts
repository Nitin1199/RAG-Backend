import { logger } from "../utils/logger";
import { generateEmbedding } from "./embeddingService";
import type { NormalizedDocument } from "../interfaces/normalizedDocument";
import { chunkDocument } from "./chunkingService";
import { assertDocumentAccess } from "./accessCatalogService";
import { deleteDocumentChunks, uploadChunks } from "./searchDocumentService";

export interface IngestDocument {
  documentId: string;
  title: string;
  content: string;
  businessUnit: string;
  accessLevel: string;
  accessGroups: string[];
}

// Indexing failed and the chunks it left behind could not be removed. Until
// `deleteDocumentChunks` succeeds, part of the document may be searchable.
export class IngestionCleanupError extends Error {
  override name = "IngestionCleanupError";
}

export type IngestionStage = "embedding" | "indexing" | "cleanup";

export interface IngestOptions {
  // Awaited before each embedding, before the index is first changed, and
  // before a failed upload is cleaned up. Throwing stops ingestion there, so a
  // caller that no longer owns the document leaves the index alone.
  checkpoint?: (stage: IngestionStage) => Promise<void>;
}

/**
 * Indexes a document, replacing any chunks it already has. The old chunks are
 * removed before the new ones are uploaded, so old and new content are never
 * searchable together, and a failure leaves the document out of the index.
 *
 * Do not run twice at once for the same document.
 */
export async function ingestDocument(
  documentId: string,
  title: string,
  content: string | NormalizedDocument,
  businessUnit: string,
  accessLevel: string,
  accessGroups: string[],
  { checkpoint }: IngestOptions = {},
) {
  logger.info({ documentId, title }, "Starting ingestion");

  await assertDocumentAccess({ businessUnit, accessLevel, accessGroups });

  // 1. Split document into chunks.
  const chunks = chunkDocument(
    content,
    documentId,
    title,
    businessUnit,
    accessLevel,
    accessGroups
  );

  logger.info({ documentId, chunkCount: chunks.length }, "Generated chunks");

  if (chunks.length === 0) {
    throw new Error("Document contains no text");
  }

  // 2. Generate embeddings. The index is untouched until all have succeeded.
  const documents = [];

  // Page numbers are not in the index schema, so they are not uploaded.
  for (const { pageStart, pageEnd, ...chunk } of chunks) {
    await checkpoint?.("embedding");
    logger.debug({ chunkId: chunk.id }, "Generating embedding");

    const embedding = await generateEmbedding(chunk.content);

    if (embedding.length !== 1536) {
      throw new Error(
        `Unexpected embedding dimensions: ${embedding.length}`
      );
    }

    documents.push({
      ...chunk,
      contentVector: embedding,
    });
  }

  await checkpoint?.("indexing");

  // 3. Remove the previous version, which may have had more chunks.
  await deleteDocumentChunks(documentId);

  // 4. Upload chunks and vectors.
  try {
    await uploadChunks(documents);
  } catch (error) {
    logger.error(
      { documentId, err: error },
      "Indexing failed, removing uploaded chunks",
    );

    await checkpoint?.("cleanup");

    try {
      await deleteDocumentChunks(documentId, {
        knownIds: documents.map((document) => document.id),
      });
    } catch (cleanupError) {
      throw new IngestionCleanupError(
        `Indexing document "${documentId}" failed, and its partial chunks ` +
          `could not be removed.`,
        { cause: new AggregateError([error, cleanupError]) },
      );
    }

    throw error;
  }

  logger.info({ documentId, chunkCount: documents.length }, "Successfully indexed chunks");

  return {
    documentId,
    title,
    totalChunks: chunks.length,
    uploadedChunks: documents.length,
  };
}
