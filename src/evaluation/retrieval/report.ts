// Writes results.json and report.md. Neither contains chunk text.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { RetrievalReport } from "../runRetrievalEvaluation";

const BANNERS = {
  "live-azure-search":
    "LIVE RESULTS from Azure AI Search, on a synthetic corpus. They do not measure retrieval over production documents, or answer quality.",
  mocked:
    "MOCKED RESULTS. No search service or embedding model was called. These test the evaluation harness and are not a measurement of retrieval quality.",
};

const number = (value: number | null) =>
  value === null ? "n/a" : String(Math.round(value * 1000) / 1000);

const list = (items: string[]) => (items.length > 0 ? items.join(", ") : "–");

const row = (cells: string[]) => `| ${cells.join(" | ")} |`;

const table = (header: string[], rows: string[][]) => [
  row(header),
  row(header.map(() => "---")),
  ...rows.map(row),
];

const share = ({ cases, of }: { cases: number; of: number }) =>
  `${cases} of ${of}`;

function robustness(report: RetrievalReport): string[] {
  const { summary: s, stability } = report;
  const pending = report.cases.filter((c) => c.pendingConfirmation);
  const invalid = [report.cases, ...report.laterPasses].flatMap((pass, i) =>
    pass
      .filter((c) => c.status === "invalid")
      .map((c) => `${c.caseId} pass ${i + 1} (${c.invalidReason})`),
  );

  return [
    "## Robustness",
    "",
    "Counts are cases where the thing happened, out of the scored cases it applies to.",
    "",
    `- Every requirement met: retrieved ${number(s.completeRetrievedRate)}, returned ${number(s.completeReturnedRate)}`,
    `- Mean reciprocal rank: ${number(s.meanReciprocalRank)}; nDCG@${report.search.topK}: ${number(s.ndcgAtK)}`,
    `- Supporting share of returned chunks: ${number(s.returnedPrecision)}`,
    `- Outdated or distractor ranked above the first supporting chunk: ${share(s.wrongAboveSupporting)}`,
    `- Outdated evidence: retrieved ${share(s.outdatedRetrieved)}, returned ${share(s.outdatedReturned)}, in context ${share(s.outdatedInContext)}`,
    `- Outdated evidence returned with no supporting chunk: ${share(s.outdatedOnlyReturned)}`,
    `- Distractor evidence: retrieved ${share(s.distractorRetrieved)}, returned ${share(s.distractorReturned)}`,
    `- Non-supporting chunks of old or draft documents returned: ${share(s.nonCurrentReturned)}`,
    `- Lowest supporting score above the threshold: ${number(s.lowestSupportingMargin)}`,
    `- No threshold would separate supporting from other chunks: ${share(s.inseparableCases)}`,
    "",
    "### By category",
    "",
    ...table(
      ["Category", "Cases", "Scored", "Chunk recall", "Returned recall", "Complete", "MRR", "Outdated returned", "Distractor returned"],
      report.categories.map((c) => [
        c.category,
        String(c.cases),
        String(c.scored),
        number(c.chunkRecallAtK),
        number(c.returnedEvidenceRecall),
        number(c.completeReturnedRate),
        number(c.meanReciprocalRank),
        share(c.outdatedReturned),
        share(c.distractorReturned),
      ]),
    ),
    "",
    ...(report.outdatedByMarking.length > 0
      ? [
          "### Outdated documents by how they are marked",
          "",
          ...table(
            ["Marking", "Case and document pairs", "Retrieved", "Returned"],
            report.outdatedByMarking.map((m) => [
              m.marking,
              String(m.labelled),
              String(m.retrieved),
              String(m.returned),
            ]),
          ),
          "",
        ]
      : []),
    "## Validity and stability",
    "",
    `- Invalid runs, left out of the metrics: ${list(invalid)}`,
    stability
      ? `- ${report.repeat} passes: mean top-${report.search.topK} overlap ${number(stability.meanTopKOverlap)}, returned set changed in ${stability.casesWithReturnedSetChange} of ${stability.cases} cases, evidence recall changed in ${stability.casesWithEvidenceRecallChange}, largest rank shift ${stability.maxRankShift}, largest rerank score range ${number(stability.maxRerankScoreRange)}`
      : "- Stability: not measured (one pass, or too few valid runs)",
    ...(pending.length > 0
      ? [
          `- **Awaiting business and security confirmation**: ${list(pending.map((c) => c.caseId))} expect that a non-employee with a matching group may read confidential and restricted documents, as the current filter allows.`,
        ]
      : []),
    "",
  ];
}

export function toMarkdown(report: RetrievalReport): string {
  const { summary: s, search, models, dataset } = report;
  const k = search.topK;

  const failedAccess = report.accessChecks.filter(
    (c) => c.unauthorizedChunkIds.length + c.missingChunkIds.length > 0,
  );

  return [
    "# Retrieval evaluation report",
    "",
    `> ${BANNERS[report.mode]}`,
    ">",
    `> ${dataset.notice}`,
    "",
    `- Run ID: ${report.runId}`,
    `- Started: ${report.startedAt}`,
    `- Mode: ${report.mode}`,
    `- Dataset: ${dataset.name} ${dataset.version} (${dataset.documents} documents, ${dataset.chunks} chunks)`,
    `- Corpus SHA-256: ${dataset.sha256 ?? "not recorded"}`,
    `- Code revision: ${report.codeRevision ?? "not recorded"}`,
    `- Passes: ${report.repeat}; failed runs over all passes: ${report.failedRuns}`,
    `- Evaluation index: ${search.indexName}`,
    `- Search: ${search.queryType}, top ${k}, k-nearest ${search.kNearestNeighbors}, semantic configuration ${search.semanticConfiguration}, minimum rerank score ${search.minimumRerankScore ?? "not observed"}`,
    `- Embeddings: ${models.embeddingDeployment}, ${models.embeddingDimensions} dimensions; no LLM`,
    `- Cases: ${s.totalCases}, successful: ${s.successfulCases}, failed: ${s.failedCases} (errors: ${s.errorCases}, invalid: ${s.invalidCases}, unauthorized: ${s.unauthorizedCases})`,
    `- Access control: **${report.accessControlPassed ? "PASS" : "FAIL"}**`,
    "",
    "## Metrics",
    "",
    "First pass. Means over the cases that expect evidence and could be scored.",
    "",
    ...table(
      ["Metric", "Documents", "Chunks (evidence)"],
      [
        [`Recall@${k}`, number(s.documentRecallAtK), number(s.chunkRecallAtK)],
        [`Precision@${k}`, number(s.documentPrecisionAtK), number(s.chunkPrecisionAtK)],
        ["Recall after threshold", number(s.returnedDocumentRecall), number(s.returnedEvidenceRecall)],
      ],
    ),
    "",
    `- Document hit rate: ${number(s.documentHitRate)}`,
    `- Chunk precision over the chunks actually retrieved: ${number(s.chunkPrecisionOfRetrieved)}`,
    `- Threshold loss: ${s.relevantChunksLostToThreshold} of ${s.relevantChunksRetrieved} relevant retrieved chunks; ${s.evidenceItemsLostToThreshold} evidence items lost`,
    `- Context retention: ${number(s.contextRetention)} (evidence recall in context: ${number(s.contextEvidenceRecall)})`,
    `- Unanswerable cases that returned nothing: ${number(s.rejectionAccuracy)}`,
    `- Retrieved chunks without a rerank score: ${s.chunksWithoutRerankScore}`,
    "",
    `Precision@${k} divides by ${k}, so empty slots count against it, and a case with one relevant chunk can score at most ${number(1 / k)}. "Documents" precision counts slots holding any chunk of an expected document.`,
    "",
    `${s.casesWithinTopK} answerable cases have a user who can read ${k} chunks or fewer. Their recall shows that access and the threshold let the evidence through, not that search ranks it well.`,
    "",
    ...robustness(report),
    "## Access control",
    "",
    `${s.accessChecks} user combinations listed through the real filter: ${s.accessChecksWithUnauthorized} admitted unauthorized chunks, ${s.accessChecksWithMissing} left readable chunks out.`,
    "",
    ...(failedAccess.length > 0
      ? table(
          ["Business unit", "Employee", "Groups", "Unauthorized", "Missing"],
          failedAccess.map((c) => [
            c.user.businessUnit,
            String(c.user.isEmployee),
            list(c.user.accessGroups),
            list(c.unauthorizedChunkIds),
            list(c.missingChunkIds),
          ]),
        )
      : []),
    "",
    "## Cases",
    "",
    ...table(
      ["Case", "Category", "Status", "Readable chunks", `Doc R@${k}`, `Chunk R@${k}`, `Chunk P@${k}`, "Returned R", "Lost to threshold", "Retention"],
      report.cases.map((c) => [
        c.caseId,
        c.category,
        c.status,
        String(c.readableChunks),
        number(c.metrics?.documentRecallAtK ?? null),
        number(c.metrics?.chunkRecallAtK ?? null),
        number(c.metrics?.chunkPrecisionAtK ?? null),
        number(c.metrics?.returnedEvidenceRecall ?? null),
        list(c.metrics?.thresholdLostChunkIds ?? []),
        number(c.metrics?.contextRetention ?? null),
      ]),
    ),
    "",
    "## Retrieved chunks",
    "",
    ...report.cases.flatMap((c) => [
      `### ${c.caseId}`,
      "",
      c.description,
      "",
      `- Question: ${c.originalQuestion}`,
      ...(c.rewriteSource
        ? [`- Search query (${c.rewriteSource}): ${c.searchQuery}`]
        : []),
      `- Expected documents: ${list(c.expectedDocumentIds)}`,
      ...(c.unauthorizedChunkIds.length > 0
        ? [`- **UNAUTHORIZED**: ${list(c.unauthorizedChunkIds)}`]
        : []),
      ...(c.invalidReason ? [`- INVALID: ${c.invalidReason}`] : []),
      ...(c.error ? [`- Error: ${c.error.errorName} (${c.error.category})`] : []),
      "",
      ...(c.chunks.length > 0
        ? table(
            ["Rank", "Chunk", "Score", "Rerank", "Returned", "In context", "Role", "Requirement"],
            c.chunks.map((chunk) => [
              String(chunk.rank),
              chunk.chunkId,
              number(chunk.score),
              number(chunk.rerankScore),
              chunk.returned ? "yes" : "no",
              chunk.inContext ? "yes" : "no",
              chunk.role,
              list(chunk.evidence.map((i) => `#${i + 1}`)),
            ]),
          )
        : ["No chunks retrieved."]),
      "",
    ]),
  ].join("\n");
}

// Each run has its own directory, so no earlier report is overwritten.
export function writeReport(report: RetrievalReport, outputDirectory: string) {
  const directory = join(outputDirectory, report.runId);
  mkdirSync(directory, { recursive: true });

  const json = join(directory, "results.json");
  const markdown = join(directory, "report.md");

  writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(markdown, toMarkdown(report));

  return { json, markdown };
}
