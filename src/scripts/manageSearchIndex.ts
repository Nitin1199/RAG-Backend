
import {
  SearchClient,
} from "@azure/search-documents";

import { AzureKeyCredential } from "@azure/core-auth";
import { config } from "../config/env";
import { loadCatalog } from "../services/accessCatalogService";

// --------------------------------------------------
// Types
// --------------------------------------------------

interface SearchDocument {
  id: string;
  documentId: string;
  title?: string;
  businessUnit?: string;
  accessLevel?: string;
  accessGroups?: string[];
}

type Action = "list" | "backfill" | "delete";

type AccessLevel =
  | "public"
  | "internal"
  | "confidential"
  | "restricted";

interface PermissionMetadata {
  accessLevel: AccessLevel;
  accessGroups: string[];
}

// --------------------------------------------------
// Configuration
// --------------------------------------------------

// Change this to:
// "list"     -> List indexed documents
// "backfill" -> Update permission metadata
// "delete"   -> Delete selected documents

const ACTION: Action = "list";

// Always run backfill with DRY_RUN = true first.
// Change to false only after reviewing the preview.

const DRY_RUN = false;

// Used only when ACTION = "delete"
const DELETE_CONFIRMATION: string = "";

// --------------------------------------------------
// Document permission mapping
// --------------------------------------------------

// Public documents have no group restrictions.
// In this learning project, public means available
// to all authorized users of the application.

const PERMISSIONS_BY_DOCUMENT_ID: Record<
  string,
  PermissionMetadata
> = {
  "azure-search-intro": {
    accessLevel: "public",
    accessGroups: ["engineering-team"],
  },

  "azure-document-intelligence": {
    accessLevel: "public",
    accessGroups: ["engineering-team", "ai-project"],
  },

  "azure-content-safety": {
    accessLevel: "confidential",
    accessGroups: ["ai-project"],
  },

  "azure-ai-language": {
    accessLevel: "restricted",
    accessGroups: ["ai-project"],
  },

  // Example:
  // "engineering-architecture": {
  //   accessLevel: "confidential",
  //   accessGroups: ["engineering-team", "ai-project"],
  // },
};

// Used only when ACTION = "delete".
// Add document IDs explicitly before running.

const DOCUMENT_IDS_TO_DELETE: string[] = [
  // "mistaken-document-id",
];

const BATCH_SIZE = 500;

// --------------------------------------------------
// Azure AI Search client
// --------------------------------------------------

const searchClient = new SearchClient<SearchDocument>(
  config.azureSearchEndpoint,
  config.azureSearchIndex,
  new AzureKeyCredential(config.azureSearchAdminKey)
);

// --------------------------------------------------
// Retrieve all indexed documents
// --------------------------------------------------

async function getAllDocuments(): Promise<SearchDocument[]> {
  console.log("\nFetching indexed documents...");

  const searchResults = await searchClient.search("*", {
    top: 1000,
    select: [
      "id",
      "documentId",
      "title",
      "businessUnit",
      "accessLevel",
      "accessGroups",
    ],
  });

  const documents: SearchDocument[] = [];

  for await (const result of searchResults.results) {
    documents.push(result.document);
  }

  console.log(`Total indexed chunks found: ${documents.length}`);

  return documents;
}

// --------------------------------------------------
// Print documents grouped by documentId
// --------------------------------------------------

function printDocuments(documents: SearchDocument[]): void {
  const groupedDocuments = new Map<
    string,
    SearchDocument[]
  >();

  for (const document of documents) {
    const existing = groupedDocuments.get(document.documentId) ?? [];

    existing.push(document);

    groupedDocuments.set(document.documentId, existing);
  }

  console.log("\n========== INDEXED DOCUMENTS ==========\n");

  for (const [documentId, chunks] of groupedDocuments) {
    const firstChunk = chunks[0];

    if (!firstChunk) {
      continue;
    }

    console.log({
      documentId,
      title: firstChunk.title,
      totalChunks: chunks.length,
      businessUnit: firstChunk.businessUnit,
      accessLevel: firstChunk.accessLevel,
      accessGroups: firstChunk.accessGroups ?? [],
    });
  }

  console.log("\n=======================================\n");
}

// --------------------------------------------------
// Validate and retrieve permission metadata
// --------------------------------------------------

function getPermissionMetadata(
  document: SearchDocument
): PermissionMetadata {
  const metadata = PERMISSIONS_BY_DOCUMENT_ID[
    document.documentId
  ];

  if (!metadata) {
    throw new Error(
      `Permission metadata missing for documentId: ${document.documentId}`
    );
  }

  const validAccessLevels: AccessLevel[] = [
    "public",
    "internal",
    "confidential",
    "restricted",
  ];

  if (!validAccessLevels.includes(metadata.accessLevel)) {
    throw new Error(
      `Invalid accessLevel for ${document.documentId}: ${metadata.accessLevel}`
    );
  }

  if (!Array.isArray(metadata.accessGroups)) {
    throw new Error(
      `accessGroups must be an array for ${document.documentId}`
    );
  }

  const hasInvalidGroup = metadata.accessGroups.some(
    (group) => !group || !group.trim()
  );

  if (hasInvalidGroup) {
    throw new Error(
      `Invalid accessGroups for ${document.documentId}`
    );
  }

  if (
    ["confidential", "restricted"].includes(metadata.accessLevel) &&
    metadata.accessGroups.length === 0
  ) {
    throw new Error(
      `${metadata.accessLevel} documents must have at least one access group: ${document.documentId}`
    );
  }

  return metadata;
}

// --------------------------------------------------
// Backfill permission metadata
// --------------------------------------------------

async function backfillPermissions(
  documents: SearchDocument[]
): Promise<void> {
  console.log("\n========== PERMISSION BACKFILL ==========\n");

  if (documents.length === 0) {
    console.log("No documents found.");
    return;
  }

  // Validate all documents before making any updates.
  // This prevents partial updates due to missing mappings.

  const updates = documents.map((document) => {
    const metadata = getPermissionMetadata(document);

    return {
      id: document.id,
      accessLevel: metadata.accessLevel,
      accessGroups: metadata.accessGroups,
    };
  });

  // Before any write: a mistyped group would hide documents from everyone.
  const { accessGroup } = await loadCatalog();
  const unknown = new Set(
    updates
      .flatMap((update) => update.accessGroups)
      .filter((group) => !accessGroup.has(group)),
  );

  if (unknown.size > 0) {
    throw new Error(
      `Not in the access catalog: ${[...unknown].join(", ")}`,
    );
  }

  console.log("Preview of permission updates:");

  console.log(
    updates.slice(0, 10).map((update) => ({
      ...update,
    }))
  );

  console.log(`\nTotal chunks to update: ${updates.length}`);

  if (DRY_RUN) {
    console.log(
      "\nDRY RUN enabled. No changes were made to Azure AI Search."
    );
    return;
  }

  let updatedCount = 0;

  for (
    let i = 0;
    i < updates.length;
    i += BATCH_SIZE
  ) {
    const batch = updates.slice(i, i + BATCH_SIZE);

    console.log(
      `Updating batch ${Math.floor(i / BATCH_SIZE) + 1}...`
    );

    // Merge only needs the key plus the fields being changed;
    // the SDK types it as the full model, so cast the partial.
    const result = await searchClient.mergeDocuments(
      batch as SearchDocument[]
    );

    const failedUpdates = result.results.filter(
      (item) => !item.succeeded
    );

    if (failedUpdates.length > 0) {
      console.error("Failed updates:", failedUpdates);

      throw new Error(
        `${failedUpdates.length} document updates failed.`
      );
    }

    updatedCount += batch.length;
  }

  console.log(
    `\nSuccessfully updated ${updatedCount} chunks.`
  );

  console.log("\n=========================================\n");
}

// --------------------------------------------------
// Delete documents by documentId
// --------------------------------------------------

async function deleteDocuments(
  documents: SearchDocument[]
): Promise<void> {
  console.log("\n========== DOCUMENT DELETION ==========\n");

  if (DOCUMENT_IDS_TO_DELETE.length === 0) {
    console.log(
      "No document IDs configured for deletion."
    );
    return;
  }

  if (DELETE_CONFIRMATION !== "DELETE") {
    console.log(
      'Deletion cancelled. Set DELETE_CONFIRMATION = "DELETE" to proceed.'
    );
    return;
  }

  const documentsToDelete = documents.filter((document) =>
    DOCUMENT_IDS_TO_DELETE.includes(document.documentId)
  );

  if (documentsToDelete.length === 0) {
    console.log("No matching documents found.");
    return;
  }

  console.log(
    `Chunks selected for deletion: ${documentsToDelete.length}`
  );

  console.log(
    "Document IDs:",
    [...new Set(documentsToDelete.map((doc) => doc.documentId))]
  );

  let deletedCount = 0;

  for (
    let i = 0;
    i < documentsToDelete.length;
    i += BATCH_SIZE
  ) {
    const batch = documentsToDelete.slice(
      i,
      i + BATCH_SIZE
    );

    const result = await searchClient.deleteDocuments(
      "id",
      batch.map((document) => document.id)
    );

    const failedDeletes = result.results.filter(
      (item) => !item.succeeded
    );

    if (failedDeletes.length > 0) {
      console.error("Failed deletions:", failedDeletes);

      throw new Error(
        `${failedDeletes.length} document deletions failed.`
      );
    }

    deletedCount += batch.length;
  }

  console.log(
    `Successfully deleted ${deletedCount} chunks.`
  );

  console.log("\n=======================================\n");
}

// --------------------------------------------------
// Main execution
// --------------------------------------------------

async function main(): Promise<void> {
  try {
    console.log("\n=======================================");
    console.log("Azure AI Search Index Management");
    console.log(`Index: ${config.azureSearchIndex}`);
    console.log(`Action: ${ACTION}`);
    console.log("=======================================\n");

    const documents = await getAllDocuments();

    switch (ACTION) {
      case "list":
        printDocuments(documents);
        break;

      case "backfill":
        printDocuments(documents);
        await backfillPermissions(documents);
        break;

      case "delete":
        await deleteDocuments(documents);
        break;

      default:
        throw new Error(`Unsupported action: ${ACTION}`);
    }
  } catch (error) {
    console.error("\nIndex management failed:");

    console.error(error);

    process.exitCode = 1;
  }
}

main();
