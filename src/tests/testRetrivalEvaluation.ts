// Retrieval evaluation against the dedicated evaluation index.
// Usage: npm run eval:retrieval            validate and show the plan, no calls
//        npm run eval:retrieval -- --live  call Azure Search and embeddings
// Options: --corpus baseline|hard (default baseline), --repeat 1-5
import { execFileSync } from "node:child_process";

import "dotenv/config";

import {
  CORPORA,
  corpusHash,
  loadCorpus,
} from "../evaluation/retrieval/corpus";
import { parseOptions } from "../evaluation/retrieval/options";
import { writeReport } from "../evaluation/retrieval/report";
import { loadEvaluationTarget } from "../evaluation/retrieval/target";
import {
  accessMatrix,
  runRetrievalEvaluation,
} from "../evaluation/runRetrievalEvaluation";

// The commit, marked if there are uncommitted changes.
function codeRevision(): string | undefined {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

  try {
    const changed = git("status", "--porcelain") !== "";

    return git("rev-parse", "--short", "HEAD") + (changed ? "+uncommitted" : "");
  } catch {
    return undefined;
  }
}

async function main() {
  // All fail before any client is created.
  const options = parseOptions(process.argv.slice(2), "--live");
  const target = loadEvaluationTarget(process.env);
  const corpus = loadCorpus(CORPORA[options.corpus]);
  const queries = corpus.cases.length * options.repeat;

  if (!options.act) {
    console.log(
      `DRY RUN: nothing was called.\n` +
        `Index: ${target.indexName}\n` +
        `Dataset: ${corpus.name} ${corpus.version}, ${corpus.cases.length} cases, ${corpus.chunks.length} chunks\n` +
        `A live run makes ${queries} embedding calls, ${queries} semantic queries ` +
        `and ${accessMatrix(corpus).length + 1} unranked queries. Add --live to run it.`,
    );
    return;
  }

  const { config } = await import("../config/env");
  const { createAzureBackend } = await import(
    "../evaluation/retrieval/azureBackend"
  );

  const revision = codeRevision();
  const report = await runRetrievalEvaluation(
    corpus,
    createAzureBackend(target),
    {
      mode: "live-azure-search",
      indexName: target.indexName,
      semanticConfiguration: config.sematicConfig,
      embeddingModel: config.foundryEmbeddingDeployment,
      corpusSha256: corpusHash(CORPORA[options.corpus]),
      ...(revision !== undefined && { codeRevision: revision }),
    },
    { repeat: options.repeat },
  );
  const paths = writeReport(report, "evaluation-results/retrieval");

  console.log(`Run ID: ${report.runId}`);
  console.log(`Access control: ${report.accessControlPassed ? "PASS" : "FAIL"}`);
  console.log(`JSON report: ${paths.json}`);
  console.log(`Markdown report: ${paths.markdown}`);

  if (!report.accessControlPassed || report.failedRuns > 0) {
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
