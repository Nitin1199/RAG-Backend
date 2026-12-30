// Creates the evaluation index and fills it with the synthetic corpus.
// Usage: npm run eval:retrieval:setup              show the plan, no calls
//        npm run eval:retrieval:setup -- --apply   create and upload
//
// It only ever creates a new index: an existing one is left untouched.
import "dotenv/config";

import { loadCorpus } from "../evaluation/retrieval/corpus";
import { loadEvaluationTarget } from "../evaluation/retrieval/target";
import { searchIndexDefinition } from "../services/searchIndexDefinition";

async function main() {
  const args = process.argv.slice(2);

  if (args.some((arg) => arg !== "--apply")) {
    throw new Error("The only argument is --apply.");
  }

  const target = loadEvaluationTarget(process.env);
  const corpus = loadCorpus();

  if (!args.includes("--apply")) {
    console.log(
      `DRY RUN: nothing was called.\n` +
        `Would create index "${target.indexName}" and upload ${corpus.chunks.length} chunks ` +
        `of ${corpus.documents.length} synthetic documents (${corpus.chunks.length} embedding calls).\n` +
        `Add --apply to do it.`,
    );
    return;
  }

  const { config } = await import("../config/env");
  const { SearchIndexClient } = await import("@azure/search-documents");
  const { AzureKeyCredential } = await import("@azure/core-auth");
  const { generateEmbedding } = await import("../services/embeddingService");
  const { createEvaluationClient } = await import(
    "../evaluation/retrieval/azureBackend"
  );

  // All embeddings first, so that a failure leaves no half-filled index.
  const documents = [];

  for (const { pageStart, pageEnd, ...chunk } of corpus.chunks) {
    const contentVector = await generateEmbedding(chunk.content);

    if (contentVector.length !== 1536) {
      throw new Error("Unexpected embedding dimensions.");
    }

    documents.push({ ...chunk, contentVector });
  }

  // The semantic configuration that src/tests/updateSemanticConfig.ts adds to
  // the application's index, under the name the application queries.
  await new SearchIndexClient(
    config.azureSearchEndpoint,
    new AzureKeyCredential(config.azureSearchAdminKey),
  ).createIndex({
    ...searchIndexDefinition(target.indexName),
    semanticSearch: {
      defaultConfigurationName: config.sematicConfig,
      configurations: [
        {
          name: config.sematicConfig,
          prioritizedFields: { contentFields: [{ name: "content" }] },
        },
      ],
    },
  });

  const { results } =
    await createEvaluationClient(target).uploadDocuments(documents);
  const failed = results.filter((result) => !result.succeeded).length;

  if (failed > 0) {
    throw new Error(
      `${failed} chunks were not uploaded. Delete the index and run again.`,
    );
  }

  console.log(
    `Created "${target.indexName}" with ${documents.length} chunks. Allow a few seconds before evaluating.`,
  );
}

main().catch(async (error) => {
  const { describeError } = await import("../utils/safeError");
  const own = error instanceof Error && error.constructor === Error;

  console.error(
    "Evaluation index setup failed:",
    own ? error.message : describeError(error),
  );
  process.exitCode = 1;
});
