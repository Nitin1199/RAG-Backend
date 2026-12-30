// Which index evaluation may touch. Free of configuration imports, so that it
// is checked before any client exists.

export interface EvaluationTarget {
  indexName: string;
}

const INDEX_NAME = /^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/;

// Refuses anything that could be the application's index. There is no default
// and no fallback.
export function loadEvaluationTarget(
  env: Record<string, string | undefined>,
): EvaluationTarget {
  const indexName = env.EVAL_SEARCH_INDEX;
  const applicationIndex = env.AZURE_SEARCH_INDEX;

  if (!indexName) {
    throw new Error("EVAL_SEARCH_INDEX is not set.");
  }

  // Needed for the comparison below.
  if (!applicationIndex) {
    throw new Error("AZURE_SEARCH_INDEX is not set.");
  }

  if (indexName.toLowerCase() === applicationIndex.trim().toLowerCase()) {
    throw new Error("EVAL_SEARCH_INDEX is the application's index.");
  }

  if (!INDEX_NAME.test(indexName)) {
    throw new Error("EVAL_SEARCH_INDEX is not a valid index name.");
  }

  if (!indexName.split("-").includes("eval")) {
    throw new Error(
      'EVAL_SEARCH_INDEX must have "eval" as a hyphen-separated part, such as "rag-eval".',
    );
  }

  return { indexName };
}
