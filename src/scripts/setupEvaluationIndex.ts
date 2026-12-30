// Creates the evaluation index and fills it with the synthetic corpus.
// Usage: npm run eval:retrieval:setup              show the plan, no calls
//        npm run eval:retrieval:setup -- --apply   create and upload
// Option: --corpus baseline|hard (default baseline)
//
// It only ever creates a new index: an existing one is left untouched.
import "dotenv/config";

import { CORPORA, loadCorpus } from "../evaluation/retrieval/corpus";
import { parseOptions } from "../evaluation/retrieval/options";
import { loadEvaluationTarget } from "../evaluation/retrieval/target";
import { searchIndexDefinition } from "../services/searchIndexDefinition";

// Keeps one upload request well under the service's size limit.
const UPLOAD_BATCH = 100;

async function main() {
  const options = parseOptions(process.argv.slice(2), "--apply");
  const target = loadEvaluationTarget(process.env);
  const corpus = loadCorpus(CORPORA[options.corpus]);

  if (!options.act) {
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

  const client = createEvaluationClient(target);
  let failed = 0;

  for (let start = 0; start < documents.length; start += UPLOAD_BATCH) {
    const { results } = await client.uploadDocuments(
      documents.slice(start, start + UPLOAD_BATCH),
    );
    failed += results.filter((result) => !result.succeeded).length;
  }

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
