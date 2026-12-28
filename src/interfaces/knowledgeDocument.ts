export type KnowledgeDocumentStatus =
  | "PENDING"
  | "PROCESSING"
  | "INDEXED"
  | "FAILED"
  | "DELETING"
  | "DELETED";

export type KnowledgeDocumentAccessLevel =
  | "public"
  | "internal"
  | "confidential"
  | "restricted";

// A version that has since been replaced. Its file is kept until the document is
// deleted; its chunks are not.
export interface KnowledgeDocumentVersion {
  version: number;
  originalFileName: string;
  blobName: string;
  contentType: string;
  fileSizeBytes: number;
  contentHash: string;
  uploadedBy: string;
  uploadedAt: string;
  // How it ended.
  status: KnowledgeDocumentStatus;
  chunkCount: number;
  indexingStartedAt?: string;
  indexedAt?: string;
  failedAt?: string;
  errorMessage?: string;
}

// One status change.
export interface KnowledgeDocumentStatusEntry {
  status: KnowledgeDocumentStatus;
  at: string;
  version: number;
  // Who or what made the change.
  by?: string;
  // Why a document became PENDING.
  event?: "uploaded" | "new-version" | "reindex" | "released";
  errorMessage?: string;
}

export interface KnowledgeDocument {
  id: string; // same as `documentId`
  documentId: string; // partition key

  title: string;
  description: string;
  originalFileName: string;
  blobName: string;
  contentType: string;
  fileSizeBytes: number;

  businessUnit: string;
  accessLevel: KnowledgeDocumentAccessLevel;
  accessGroups: string[];

  status: KnowledgeDocumentStatus;
  version: number;
  contentHash: string;
  chunkCount: number;

  processingStartedAt?: string;
  attemptCount: number;
  errorMessage?: string;

  uploadedBy: string;
  updatedBy: string;

  createdAt: string;
  updatedAt: string;
  indexedAt?: string;

  // When the current version was uploaded. Absent for version 1: `createdAt`.
  versionUploadedAt?: string;
  // When processing again was last asked for. Cleared by a new version.
  queuedAt?: string;
  // When the latest attempt began. Unlike `processingStartedAt`, it is kept.
  indexingStartedAt?: string;
  failedAt?: string;
  // The version whose chunks are in the search index, if any.
  indexedVersion?: number;
  previousVersions?: KnowledgeDocumentVersion[];
  // Absent on older records: read it through `statusHistory`.
  statusHistory?: KnowledgeDocumentStatusEntry[];

  deletedAt?: string;
  deletedBy?: string;

  // Set by Cosmos DB.
  _etag?: string;
}
