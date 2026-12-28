
import { SearchClient } from "@azure/search-documents";
import { AzureKeyCredential } from "@azure/core-auth";
import { createHash } from "node:crypto";

import { config } from "../config/env";
import { logger } from "../utils/logger";
import { generateEmbedding } from "./embeddingService";
import { splitIntoChunks } from "./chunkingService";
import { assertKnownAccess } from "./accessCatalogService";

const searchClient = new SearchClient(
  config.azureSearchEndpoint,
  config.azureSearchIndex,
  new AzureKeyCredential(config.azureSearchAdminKey)
);

export interface IngestDocument {
  documentId: string;
  title: string;
  content: string;
  businessUnit: string;
  accessLevel: string;
  accessGroups: string[];
}

export async function ingestDocument(
  documentId: string,
  title: string,
  text: string,
  businessUnit: string,
  accessLevel: string,
  accessGroups: string[],
) {
  logger.info({ documentId, title }, "Starting ingestion");

  await assertKnownAccess(businessUnit, accessGroups);

  // 1. Split document into chunks.
  const chunks = splitIntoChunks(
    text,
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

  // 2. Generate embeddings.
  const documents = [];

  for (const chunk of chunks) {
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

  // 3. Upload chunks and vectors.
  const result = await searchClient.uploadDocuments(documents);

  const failedDocuments = result.results.filter(
    (item) => !item.succeeded
  );

  if (failedDocuments.length > 0) {
    throw new Error(
      `Failed to upload ${failedDocuments.length} documents: ${
        failedDocuments.map((item) => item.errorMessage).join("; ")
      }`
    );
  }

  logger.info({ documentId, chunkCount: documents.length }, "Successfully indexed chunks");

  return {
    documentId,
    title,
    totalChunks: chunks.length,
    uploadedChunks: result.results.length,
  };
}
