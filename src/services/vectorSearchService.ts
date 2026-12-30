import { SearchClient } from "@azure/search-documents";

import { AzureKeyCredential } from "@azure/core-auth";

import { config } from "../config/env";
import { logger } from "../utils/logger";
import { escapeODataValue } from "../utils/odata";
import { generateEmbedding } from "./embeddingService";
import type { CatalogType } from "../interfaces/accessCatalog";
import type { UserContext } from "../interfaces/userContext";

const MIN_RERANK_SCORE = 2.0;

// Shape of a document in the Azure AI Search index (see searchIndexService.ts).
export interface SearchDocument {
  id: string;
  documentId: string;
  title: string;
  content: string;
  contentVector?: number[];
  businessUnit?: string;
  accessLevel?: string;
  accessGroups?: string[];
}

const searchClient = new SearchClient<SearchDocument>(
  config.azureSearchEndpoint,
  config.azureSearchIndex,
  new AzureKeyCredential(config.azureSearchAdminKey),
);

// How many indexed chunks carry a catalog value.
export async function countIndexedChunksWith(
  type: CatalogType,
  id: string,
): Promise<number> {
  const value = `'${escapeODataValue(id)}'`;
  const { count } = await searchClient.search("*", {
    top: 0,
    includeTotalCount: true,
    filter:
      type === "businessUnit"
        ? `businessUnit eq ${value}`
        : `accessGroups/any(g: g eq ${value})`,
  });

  // Unknown must not read as unused.
  if (count === undefined) {
    throw new Error("Azure AI Search returned no count.");
  }

  return count;
}

// --------------------------------------------------
// Build authorization filter
// --------------------------------------------------

function buildAuthorizationFilter(userContext: UserContext): string {
  if (!userContext.userId?.trim()) {
    throw new Error("User ID is required.");
  }

  if (!userContext.businessUnit?.trim()) {
    throw new Error("User business unit is required.");
  }

  if (!Array.isArray(userContext.accessGroups)) {
    throw new Error("User access groups must be an array.");
  }

  const businessUnit = escapeODataValue(userContext.businessUnit);

  const accessConditions: string[] = ["accessLevel eq 'public'"];

  // Internal documents are available to employees.
  if (userContext.isEmployee) {
    accessConditions.push("accessLevel eq 'internal'");
  }

  // Confidential and restricted documents require
  // membership in at least one assigned access group.
  const groups = [
    ...new Set(
      userContext.accessGroups
        .filter((group) => typeof group === "string")
        .map((group) => group.trim())
        .filter(Boolean),
    ),
  ];

  if (groups.length > 0) {
    const groupConditions = groups
      .map((group) => `g eq '${escapeODataValue(group)}'`)
      .join(" or ");

    const groupFilter = `accessGroups/any(g: ${groupConditions})`;

    accessConditions.push(`(accessLevel eq 'confidential' and ${groupFilter})`);

    accessConditions.push(`(accessLevel eq 'restricted' and ${groupFilter})`);
  }

  const permissionFilter = `(${accessConditions.join(" or ")})`;

  // Business-unit scope is enforced independently
  // of the document's access level.
  return `businessUnit eq '${businessUnit}' and ${permissionFilter}`;
}

// Whether the user could retrieve each of these documents now. The same filter
// as retrieval, applied to the index as it is now, so a document that was
// removed, moved or restricted since is refused. Search errors are thrown.
export async function canAccessDocuments(
  documentIds: string[],
  userContext: UserContext,
): Promise<boolean> {
  const filter = buildAuthorizationFilter(userContext);

  const allowed = await Promise.all(
    [...new Set(documentIds)].map(async (documentId) => {
      if (!documentId) return false;

      const { results } = await searchClient.search("*", {
        filter: `documentId eq '${escapeODataValue(documentId)}' and ${filter}`,
        select: ["documentId"],
        top: 1,
      });

      for await (const { document } of results) {
        if (document.documentId === documentId) return true;
      }

      return false;
    }),
  );

  return allowed.every(Boolean);
}

function deduplicateChunks<T extends { document: { id: string } }>(
  matches: T[],
): { uniqueMatches: T[]; duplicatesRemoved: number } {
  const seen = new Set<string>();

  const uniqueMatches = matches.filter((match) => {
    if (seen.has(match.document.id)) {
      return false;
    }

    seen.add(match.document.id);
    return true;
  });

  return {
    uniqueMatches,
    duplicatesRemoved: matches.length - uniqueMatches.length,
  };
}

export async function searchDocuments(
  question: string,
  userContext: UserContext,
  topK = 3,
  requestId?: string,
) {
  const requestLogger = logger.child({ requestId });
  const startTime = Date.now();

  requestLogger.info({ topK }, "[Search] Search started");

  // 1. Convert user question into a vector.
  const queryEmbedding = await generateEmbedding(question, requestId);

  if (queryEmbedding.length !== 1536) {
    throw new Error("Query embedding dimension mismatch");
  }

  const filter = buildAuthorizationFilter(userContext);

  // Avoid logging user IDs, group information or the filter itself
  // in production logs.
  requestLogger.debug("[Search] Authorization filter applied");

  // 2. Execute vector similarity search.
  const searchResults = await searchClient.search(question, {
    top: topK,
    queryType: "semantic",
    semanticSearchOptions: {
      configurationName: config.sematicConfig,
    },
    // Only add `filter` when there is one: with exactOptionalPropertyTypes,
    // an optional property can be left out but can't be set to undefined.
    ...(filter ? { filter } : {}),
    select: [
      "id",
      "documentId",
      "title",
      "content",
      "businessUnit",
      "accessLevel",
      "accessGroups",
    ],
    vectorSearchOptions: {
      queries: [
        {
          kind: "vector",
          vector: queryEmbedding,
          fields: ["contentVector"],
          kNearestNeighborsCount: topK,
        },
      ],
    },
  });

  // 3. Collect matching documents.
  const matches = [];

  for await (const result of searchResults.results) {
    matches.push({
      document: result.document,
      score: result.score,
      rerankScore: result.rerankerScore,
    });
  }

  const relevantMatches = matches.filter((match) => {
    const rerankScore = match.rerankScore;

    return typeof rerankScore === "number" && rerankScore >= MIN_RERANK_SCORE;
  });

  requestLogger.info(
    {
      retrievedCount: matches.length,
      relevantCount: relevantMatches.length,
      rejectedCount: matches.length - relevantMatches.length,
      minimumRerankScore: MIN_RERANK_SCORE,
      durationMs: Date.now() - startTime,
      results: matches.map((match) => ({
        documentId: match.document.documentId,
        rerankScore: match.rerankScore,
        retained:
          typeof match.rerankScore === "number" &&
          match.rerankScore >= MIN_RERANK_SCORE,
      })),
    },
    "[Search] Relevance filtering completed",
  );

  const { uniqueMatches, duplicatesRemoved } =
  deduplicateChunks(relevantMatches);

requestLogger.info(
  {
    relevantCount: relevantMatches.length,
    uniqueCount: uniqueMatches.length,
    duplicatesRemoved,
  },
  "[Search] Chunk deduplication completed",
);

return uniqueMatches;
}
