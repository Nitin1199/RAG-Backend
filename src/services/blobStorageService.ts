// Stores the original files of knowledge documents in a private Blob container.
// Independent of HTTP: callers pass bytes and get plain values back.
import { createHash } from "node:crypto";

import { RestError, type BlockBlobClient } from "@azure/storage-blob";

import { documentContainerClient } from "../config/blobStorage";
import { AppError } from "../utils/AppError";
import { logger } from "../utils/logger";
import {
  DOCUMENT_FILE_TYPES,
  documentFileSchema,
  fileExtension,
} from "../validators/documentFileValidator";

export interface UploadDocumentBlobInput {
  documentId: string; // from `randomUUID()`
  version: number;
  originalFileName: string;
  contentType: string;
  content: Buffer;
}

// The file fields of a KnowledgeDocument. The original file name is kept there
// and is never part of the blob.
export interface UploadedDocumentBlob {
  blobName: string;
  contentType: string;
  fileSizeBytes: number;
  contentHash: string; // SHA-256, hex
}

export interface DocumentBlobProperties {
  blobName: string;
  contentType: string;
  fileSizeBytes: number;
  lastModified: Date;
  etag: string;
}

export interface DownloadedDocumentBlob {
  content: Buffer;
  contentType: string;
  fileSizeBytes: number;
}

const DOCUMENT_ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const DOCUMENT_ID_PATTERN = new RegExp(`^${DOCUMENT_ID}$`);
const BLOB_NAME_PATTERN = new RegExp(
  `^${DOCUMENT_ID}/v[1-9][0-9]*/original\\.(${Object.keys(DOCUMENT_FILE_TYPES).join("|")})$`,
);

function blobClient(blobName: string): BlockBlobClient {
  // Keeps every operation inside the paths this service writes.
  if (!BLOB_NAME_PATTERN.test(blobName)) {
    throw new AppError("Invalid document blob name.", 400);
  }

  return documentContainerClient.getBlockBlobClient(blobName);
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof RestError)) return undefined;

  const { errorCode } = (error.details ?? {}) as { errorCode?: string };

  return errorCode ?? error.code;
}

// A missing container is also a 404, but it is a configuration fault.
const isBlobNotFound = (error: unknown) => errorCode(error) === "BlobNotFound";

// Turns a failure into an AppError. SDK errors carry the signed request and the
// account URL, so only their status and code are logged, and no cause is kept.
function storageError(
  error: unknown,
  operation: string,
  blobName: string,
): AppError {
  if (error instanceof AppError) return error;

  if (isBlobNotFound(error)) {
    return new AppError("Document file not found.", 404);
  }

  logger.error(
    {
      operation,
      blobName,
      statusCode: error instanceof RestError ? error.statusCode : undefined,
      errorCode: errorCode(error),
      errorName: error instanceof Error ? error.name : undefined,
    },
    "[Blob] Storage operation failed",
  );

  return new AppError("Document storage is unavailable.", 503);
}

/**
 * Stores one version of a document. An existing blob is never overwritten: the
 * upload fails with 409.
 */
export async function uploadDocumentBlob({
  documentId,
  version,
  ...file
}: UploadDocumentBlobInput): Promise<UploadedDocumentBlob> {
  if (!DOCUMENT_ID_PATTERN.test(documentId)) {
    throw new AppError("Invalid document ID.", 400);
  }

  if (!Number.isSafeInteger(version) || version < 1) {
    throw new AppError("Invalid document version.", 400);
  }

  const parsed = documentFileSchema.safeParse(file);

  if (!parsed.success) {
    throw new AppError(parsed.error.issues[0]!.message, 400);
  }

  const { originalFileName, content } = parsed.data;
  const extension = fileExtension(originalFileName)!;
  const blobName = `${documentId}/v${version}/original.${extension}`;
  const contentType = DOCUMENT_FILE_TYPES[extension].storedContentType;

  try {
    await blobClient(blobName).upload(content, content.length, {
      blobHTTPHeaders: { blobContentType: contentType },
      conditions: { ifNoneMatch: "*" },
    });
  } catch (error) {
    if (errorCode(error) === "BlobAlreadyExists") {
      throw new AppError("This document version is already stored.", 409);
    }

    throw storageError(error, "upload", blobName);
  }

  logger.info(
    { blobName, fileSizeBytes: content.length },
    "[Blob] Document stored",
  );

  return {
    blobName,
    contentType,
    fileSizeBytes: content.length,
    contentHash: createHash("sha256").update(content).digest("hex"),
  };
}

// Reads the whole file into memory, which the size limit keeps small.
export async function downloadDocumentBlob(
  blobName: string,
): Promise<DownloadedDocumentBlob> {
  const client = blobClient(blobName);
  // The name has passed the pattern, so its extension is a known one.
  const { maxBytes } = DOCUMENT_FILE_TYPES[fileExtension(blobName)!];

  try {
    const response = await client.download();
    const stream = response.readableStreamBody;

    if (!stream) {
      throw new Error("Download returned no content.");
    }

    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of stream) {
      size += chunk.length;

      // Something other than this service may have written the blob.
      if (size > maxBytes) {
        throw new Error("Stored document is larger than the limit.");
      }

      chunks.push(Buffer.from(chunk));
    }

    return {
      content: Buffer.concat(chunks),
      contentType: response.contentType ?? "application/octet-stream",
      fileSizeBytes: size,
    };
  } catch (error) {
    throw storageError(error, "download", blobName);
  }
}

// Returns false if there was nothing to delete.
export async function deleteDocumentBlob(blobName: string): Promise<boolean> {
  const client = blobClient(blobName);

  try {
    await client.delete({ deleteSnapshots: "include" });

    return true;
  } catch (error) {
    if (isBlobNotFound(error)) return false;

    throw storageError(error, "delete", blobName);
  }
}

async function readProperties(
  blobName: string,
): Promise<DocumentBlobProperties | null> {
  const client = blobClient(blobName);

  try {
    const properties = await client.getProperties();

    return {
      blobName,
      contentType: properties.contentType ?? "application/octet-stream",
      fileSizeBytes: properties.contentLength!,
      lastModified: properties.lastModified!,
      etag: properties.etag!,
    };
  } catch (error) {
    if (isBlobNotFound(error)) return null;

    throw storageError(error, "getProperties", blobName);
  }
}

// Fails with 404 if the blob does not exist.
export async function getDocumentBlobProperties(
  blobName: string,
): Promise<DocumentBlobProperties> {
  const properties = await readProperties(blobName);

  if (!properties) {
    throw new AppError("Document file not found.", 404);
  }

  return properties;
}

// Not the SDK's `exists()`, which also answers false for a missing container.
export async function documentBlobExists(blobName: string): Promise<boolean> {
  return (await readProperties(blobName)) !== null;
}
