// Retrieval evaluation against the dedicated evaluation index.
// Usage: npm run eval:retrieval            validate and show the plan, no calls
//        npm run eval:retrieval -- --live  call Azure Search and embeddings
import "dotenv/config";

import { loadCorpus } from "../evaluation/retrieval/corpus";
import { writeReport } from "../evaluation/retrieval/report";
import { loadEvaluationTarget } from "../evaluation/retrieval/target";
import {
  accessMatrix,
  runRetrievalEvaluation,
} from "../evaluation/runRetrievalEvaluation";

async function main() {
  const args = process.argv.slice(2);

  if (args.some((arg) => arg !== "--live")) {
    throw new Error("The only argument is --live.");
  }

  // Both fail before any client is created.
  const target = loadEvaluationTarget(process.env);
  const corpus = loadCorpus();

  if (!args.includes("--live")) {
    console.log(
      `DRY RUN: nothing was called.\n` +
        `Index: ${target.indexName}\n` +
        `Dataset: ${corpus.name} ${corpus.version}, ${corpus.cases.length} cases, ${corpus.chunks.length} chunks\n` +
        `A live run makes ${corpus.cases.length} embedding calls, ${corpus.cases.length} semantic queries ` +
        `and ${accessMatrix(corpus).length + 1} unranked queries. Add --live to run it.`,
    );
    return;
  }

  const { config } = await import("../config/env");
  const { createAzureBackend } = await import(
    "../evaluation/retrieval/azureBackend"
  );

  const report = await runRetrievalEvaluation(
    corpus,
    createAzureBackend(target),
    {
      mode: "live-azure-search",
      indexName: target.indexName,
      semanticConfiguration: config.sematicConfig,
      embeddingModel: config.foundryEmbeddingDeployment,
    },
  );
  const paths = writeReport(report, "evaluation-results/retrieval");

  console.log(`Run ID: ${report.runId}`);
  console.log(`Access control: ${report.accessControlPassed ? "PASS" : "FAIL"}`);
  console.log(`JSON report: ${paths.json}`);
  console.log(`Markdown report: ${paths.markdown}`);

  if (!report.accessControlPassed || report.summary.failedCases > 0) {
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  // Configuration errors are this script's own; others may carry request data.
  const { describeError } = await import("../utils/safeError");
  const own = error instanceof Error && error.constructor === Error;

  console.error(
    "Retrieval evaluation failed:",
    own ? error.message : describeError(error),
  );
  process.exitCode = 1;
});
