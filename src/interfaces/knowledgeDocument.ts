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

  deletedAt?: string;
  deletedBy?: string;

  // Set by Cosmos DB.
  _etag?: string;
}
