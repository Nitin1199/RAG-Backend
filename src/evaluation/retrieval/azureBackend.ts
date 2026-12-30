// Connects the runner to the evaluation index. Loads the application
// configuration, so import it only for a live run.
import { AzureKeyCredential } from "@azure/core-auth";
import { SearchClient } from "@azure/search-documents";

import { config } from "../../config/env";
import {
  searchDocuments,
  type RetrievalMatch,
  type SearchDocument,
} from "../../services/vectorSearchService";
import type { RetrievalBackend } from "../runRetrievalEvaluation";
import type { EvaluationTarget } from "./target";

// The corpus is far below one page; a fuller index is rejected by the check
// that it matches the corpus.
const LIST_LIMIT = 1000;

export function createEvaluationClient({ indexName }: EvaluationTarget) {
  return new SearchClient<SearchDocument>(
    config.azureSearchEndpoint,
    indexName,
    new AzureKeyCredential(config.azureSearchAdminKey),
  );
}

export function createAzureBackend(target: EvaluationTarget): RetrievalBackend {
  const client = createEvaluationClient(target);

  return {
    async search(query, user, topK, requestId) {
      let retrieved: RetrievalMatch[] = [];
      let minimumRerankScore = Number.NaN;

      const returned = await searchDocuments(query, user, topK, requestId, {
        client,
        onMatches: (matches, minimum) => {
          retrieved = matches;
          minimumRerankScore = minimum;
        },
      });

      return { retrieved, returned, minimumRerankScore };
    },

    async listChunks(filter) {
      const { results } = await client.search("*", {
        ...(filter ? { filter } : {}),
        top: LIST_LIMIT,
        select: [
          "id",
          "documentId",
          "content",
          "businessUnit",
          "accessLevel",
          "accessGroups",
        ],
      });
      const chunks = [];

      for await (const { document } of results) chunks.push(document);

      return chunks;
    },
  };
}
