// Retrieval-only evaluation. No LLM, Cosmos DB or conversation is involved.
// The search itself is passed in, so this module loads no configuration.
import { randomUUID } from "node:crypto";

import { buildAuthorizationFilter } from "../utils/authorizationFilter";
import { describeError } from "../utils/safeError";
import { selectContext } from "./retrieval/context";
import {
  mayRead,
  normalizeText,
  requirementsOf,
  type Corpus,
  type EvaluationUser,
  type Marking,
  type RetrievalCase,
} from "./retrieval/corpus";
import {
  markChunks,
  mean,
  scoreCase,
  type CaseMetrics,
  type ScoredChunk,
} from "./retrievalEvaluator";
import type { RetrievalMatch } from "../services/vectorSearchService";
import type { UserContext } from "../interfaces/userContext";

export const TOP_K = 8;

export interface IndexedChunk {
  id: string;
  documentId: string;
  content?: string;
  businessUnit?: string;
  accessLevel?: string;
  accessGroups?: string[];
}

export interface RetrievalBackend {
  // Every match before the threshold, and what searchDocuments returned.
  search(
    query: string,
    user: UserContext,
    topK: number,
    requestId: string,
  ): Promise<{
    retrieved: RetrievalMatch[];
    returned: RetrievalMatch[];
    minimumRerankScore: number;
  }>;
  // All chunks a filter admits, unranked. No filter: the whole index.
  listChunks(filter?: string): Promise<IndexedChunk[]>;
}

export interface RunSettings {
  mode: "live-azure-search" | "mocked";
  indexName: string;
  semanticConfiguration: string;
  embeddingModel: string;
  // What was measured, so that two runs can be compared.
  corpusSha256?: string;
  codeRevision?: string;
}

export type InvalidReason =
  | "missing_rerank_score"
  | "threshold_not_observed"
  | "no_results";

export interface RetrievalCaseResult {
  caseId: string;
  category: RetrievalCase["category"];
  description: string;
  // "invalid": search answered, but not in a way that can be scored.
  status: "completed" | "error" | "unauthorized" | "invalid";
  invalidReason: InvalidReason | null;
  pendingConfirmation: string | null;
  originalQuestion: string;
  searchQuery: string;
  rewriteSource: string | null;
  expectedDocumentIds: string[];
  // How many chunks this user may read. Near topK, recall says little.
  readableChunks: number;
  chunks: ScoredChunk[];
  metrics: CaseMetrics | null;
  unauthorizedChunkIds: string[];
  error?: ReturnType<typeof describeError>;
}

export interface AccessCheck {
  user: EvaluationUser;
  admittedChunks: number;
  unauthorizedChunkIds: string[];
  // Readable chunks that the filter left out.
  missingChunkIds: string[];
}

// Every business unit, employee status and group membership the corpus can
// tell apart, plus ones that match nothing.
export function accessMatrix(corpus: Corpus): EvaluationUser[] {
  const units = [...new Set(corpus.documents.map((d) => d.businessUnit))];
  const groups = [...new Set(corpus.documents.flatMap((d) => d.accessGroups))];
  const memberships = [
    [],
    ...groups.map((group) => [group]),
    ...(groups.length > 2
      ? groups.flatMap((a, i) => groups.slice(i + 1).map((b) => [a, b]))
      : []),
    ...(groups.length > 1 ? [groups] : []),
    ["syn-no-such-group"],
  ];

  return [...units, "syn-no-such-unit"].flatMap((businessUnit) =>
    [true, false].flatMap((isEmployee) =>
      memberships.map((accessGroups) => ({
        businessUnit,
        isEmployee,
        accessGroups,
      })),
    ),
  );
}

// The index must hold exactly the corpus. Anything else means the wrong index
// or a stale one, and measuring it would mislead.
export async function assertIndexMatches(
  corpus: Corpus,
  backend: RetrievalBackend,
) {
  const describe = (chunk: IndexedChunk) =>
    JSON.stringify([
      chunk.documentId,
      chunk.content,
      chunk.businessUnit,
      chunk.accessLevel,
      chunk.accessGroups,
    ]);
  const indexed = await backend.listChunks();
  const wanted = new Map(corpus.chunks.map((c) => [c.id, describe(c)]));
  const foreign = indexed.filter((chunk) => !wanted.has(chunk.id)).length;
  const actual = new Map(indexed.map((c) => [c.id, describe(c)]));
  const stale = [...wanted].filter(([id, value]) => actual.get(id) !== value);

  if (foreign > 0 || stale.length > 0) {
    throw new Error(
      `The evaluation index does not match the corpus: ${foreign} chunks that ` +
        `are not in it, ${stale.length} missing or different.`,
    );
  }
}

const userContext = (user: EvaluationUser): UserContext => ({
  userId: "evaluation-user",
  ...user,
});

async function checkAccess(
  corpus: Corpus,
  backend: RetrievalBackend,
): Promise<AccessCheck[]> {
  const checks: AccessCheck[] = [];

  for (const user of accessMatrix(corpus)) {
    const admitted = new Set(
      (
        await backend.listChunks(buildAuthorizationFilter(userContext(user)))
      ).map((chunk) => chunk.id),
    );
    const readable = new Set(
      corpus.chunks.filter((c) => mayRead(user, c)).map((c) => c.id),
    );

    checks.push({
      user,
      admittedChunks: admitted.size,
      unauthorizedChunkIds: [...admitted].filter((id) => !readable.has(id)),
      missingChunkIds: [...readable].filter((id) => !admitted.has(id)),
    });
  }

  return checks;
}

async function runCase(
  testCase: RetrievalCase,
  corpus: Corpus,
  backend: RetrievalBackend,
  runId: string,
) {
  const searchQuery = testCase.rewrittenQuery ?? testCase.question;
  const requirements = requirementsOf(testCase);
  const negatives = {
    outdated: testCase.outdated,
    distractor: testCase.distractor,
  };
  const readable = corpus.chunks.filter((c) => mayRead(testCase.user, c));
  const nonCurrentDocumentIds = new Set(
    corpus.documents
      .filter((d) => d.status && d.status !== "current")
      .map((d) => d.documentId),
  );
  const base = {
    caseId: testCase.id,
    category: testCase.category,
    description: testCase.description,
    originalQuestion: testCase.question,
    searchQuery,
    rewriteSource: testCase.rewriteSource ?? null,
    expectedDocumentIds: [
      ...new Set(
        requirements.flatMap((r) => r.anyOf.map((item) => item.documentId)),
      ),
    ],
    readableChunks: readable.length,
    invalidReason: null,
    pendingConfirmation: testCase.pendingConfirmation ?? null,
  };

  try {
    const { retrieved, returned, minimumRerankScore } = await backend.search(
      searchQuery,
      userContext(testCase.user),
      TOP_K,
      `eval-${runId}-${testCase.id}`,
    );

    // Judged by the corpus, not by the metadata the index sent back. A chunk
    // the corpus does not know is not authorized either.
    const unauthorizedChunkIds = [...retrieved, ...returned]
      .map((match) => match.document.id)
      .filter((id) => {
        const chunk = corpus.chunks.find((c) => c.id === id);
        return !chunk || !mayRead(testCase.user, chunk);
      });

    // As in ragService, the budget counts the question as asked.
    const context = selectContext(
      testCase.question,
      testCase.history ?? [],
      returned,
    );
    const chunks = markChunks(
      retrieved.map((match) => ({
        chunkId: match.document.id,
        documentId: match.document.documentId,
        content: match.document.content,
        score: match.score,
        rerankScore: match.rerankScore,
      })),
      new Set(returned.map((match) => match.document.id)),
      new Set(context.map((match) => match.document.id)),
      requirements,
      TOP_K,
      negatives,
    );

    // A failed semantic ranking shows as missing scores, and the threshold then
    // drops everything: that must not read as a retrieval result.
    const invalidReason: InvalidReason | null =
      !Number.isFinite(minimumRerankScore)
        ? "threshold_not_observed"
        : retrieved.length === 0 && readable.length > 0
          ? "no_results"
          : retrieved.some((match) => !Number.isFinite(match.rerankScore))
            ? "missing_rerank_score"
            : null;

    const supportingAvailable = readable.filter((chunk) =>
      requirements.some((r) =>
        r.anyOf.some(
          (item) =>
            item.documentId === chunk.documentId &&
            normalizeText(chunk.content).includes(normalizeText(item.quote)),
        ),
      ),
    ).length;

    const result: RetrievalCaseResult = {
      ...base,
      // Unauthorized retrieval is reported whatever else is wrong.
      status:
        unauthorizedChunkIds.length > 0
          ? "unauthorized"
          : invalidReason
            ? "invalid"
            : "completed",
      invalidReason,
      chunks,
      metrics: invalidReason
        ? null
        : scoreCase(chunks, requirements, TOP_K, {
            negatives,
            supportingAvailable,
            minimumRerankScore,
            nonCurrentDocumentIds,
          }),
      unauthorizedChunkIds: [...new Set(unauthorizedChunkIds)],
    };

    return { result, minimumRerankScore };
  } catch (error) {
    const result: RetrievalCaseResult = {
      ...base,
      status: "error",
      chunks: [],
      metrics: null,
      unauthorizedChunkIds: [],
      error: describeError(error),
    };

    return { result, minimumRerankScore: undefined };
  }
}

function summarize(
  cases: RetrievalCaseResult[],
  accessChecks: AccessCheck[],
) {
  const scored = cases.flatMap((c) => (c.metrics ? [c.metrics] : []));
  const total = (value: (m: CaseMetrics) => unknown[]) =>
    scored.reduce((sum, m) => sum + value(m).length, 0);
  const answerable = scored.filter((m) => m.completeRetrieved !== null);
  const margins = scored.flatMap((m) => m.lowestSupportingMargin ?? []);

  return {
    totalCases: cases.length,
    successfulCases: cases.filter((c) => c.status === "completed").length,
    failedCases: cases.filter((c) => c.status !== "completed").length,
    errorCases: cases.filter((c) => c.status === "error").length,
    invalidCases: cases.filter((c) => c.status === "invalid").length,
    // Answerable cases where top K covers everything the user may read.
    casesWithinTopK: cases.filter(
      (c) => c.expectedDocumentIds.length > 0 && c.readableChunks <= TOP_K,
    ).length,
    documentRecallAtK: average(scored, (m) => m.documentRecallAtK),
    documentPrecisionAtK: average(scored, (m) => m.documentPrecisionAtK),
    documentHitRate: average(scored, (m) => m.documentHit),
    chunkRecallAtK: average(scored, (m) => m.chunkRecallAtK),
    chunkPrecisionAtK: average(scored, (m) => m.chunkPrecisionAtK),
    chunkPrecisionOfRetrieved: average(scored, (m) => m.chunkPrecisionOfRetrieved),
    returnedDocumentRecall: average(scored, (m) => m.returnedDocumentRecall),
    returnedEvidenceRecall: average(scored, (m) => m.returnedEvidenceRecall),
    returnedPrecision: average(scored, (m) => m.returnedPrecision),
    completeRetrievedRate: average(scored, (m) => m.completeRetrieved),
    completeReturnedRate: average(scored, (m) => m.completeReturned),
    meanReciprocalRank: average(scored, (m) => m.reciprocalRank),
    ndcgAtK: average(scored, (m) => m.ndcgAtK),
    wrongAboveSupporting: occurrence(scored, (m) => m.wrongAboveSupporting),
    outdatedRetrieved: occurrence(scored, (m) => m.outdatedRetrieved),
    outdatedReturned: occurrence(scored, (m) => m.outdatedReturned),
    outdatedInContext: occurrence(scored, (m) => m.outdatedInContext),
    outdatedOnlyReturned: occurrence(scored, (m) => m.outdatedOnlyReturned),
    distractorRetrieved: occurrence(scored, (m) => m.distractorRetrieved),
    distractorReturned: occurrence(scored, (m) => m.distractorReturned),
    nonCurrentReturned: occurrence(scored, (m) => m.nonCurrentReturned),
    lowestSupportingMargin: margins.length > 0 ? Math.min(...margins) : null,
    inseparableCases: occurrence(answerable, (m) =>
      m.separable === null ? null : !m.separable,
    ),
    relevantChunksRetrieved: total((m) => m.relevantRetrievedChunkIds),
    relevantChunksLostToThreshold: total((m) => m.thresholdLostChunkIds),
    evidenceItemsLostToThreshold: total((m) => m.thresholdLostEvidence),
    contextRetention: average(scored, (m) => m.contextRetention),
    contextEvidenceRecall: average(scored, (m) => m.contextEvidenceRecall),
    rejectionAccuracy: average(scored, (m) => m.rejectionCorrect),
    // Without a score, the threshold rejects a chunk whatever its relevance.
    chunksWithoutRerankScore: cases
      .flatMap((c) => c.chunks)
      .filter((chunk) => chunk.rerankScore === null).length,
    unauthorizedCases: cases.filter((c) => c.status === "unauthorized").length,
    accessChecks: accessChecks.length,
    accessChecksWithUnauthorized: accessChecks.filter(
      (c) => c.unauthorizedChunkIds.length > 0,
    ).length,
    accessChecksWithMissing: accessChecks.filter(
      (c) => c.missingChunkIds.length > 0,
    ).length,
  };
}

type Value = number | boolean | null;

const average = (scored: CaseMetrics[], value: (m: CaseMetrics) => Value) =>
  mean(
    scored.map((m) => {
      const v = value(m);
      return v === null ? null : Number(v);
    }),
  );

// In how many of the cases where it is defined something happened at all.
function occurrence(
  scored: CaseMetrics[],
  value: (m: CaseMetrics) => Value,
) {
  const values = scored.map(value).filter((v) => v !== null);

  return { cases: values.filter(Boolean).length, of: values.length };
}

function summarizeCategories(cases: RetrievalCaseResult[]) {
  return [...new Set(cases.map((c) => c.category))].map((category) => {
    const members = cases.filter((c) => c.category === category);
    const scored = members.flatMap((c) => (c.metrics ? [c.metrics] : []));

    return {
      category,
      cases: members.length,
      scored: scored.length,
      chunkRecallAtK: average(scored, (m) => m.chunkRecallAtK),
      returnedEvidenceRecall: average(scored, (m) => m.returnedEvidenceRecall),
      completeReturnedRate: average(scored, (m) => m.completeReturned),
      meanReciprocalRank: average(scored, (m) => m.reciprocalRank),
      outdatedReturned: occurrence(scored, (m) => m.outdatedReturned),
      distractorReturned: occurrence(scored, (m) => m.distractorReturned),
    };
  });
}

// Which way of marking an old version keeps it out. Counted per case and
// labelled document.
function summarizeMarkings(corpus: Corpus, cases: RetrievalCaseResult[]) {
  const totals = new Map<Marking, { labelled: number; retrieved: number; returned: number }>();

  for (const testCase of corpus.cases) {
    const result = cases.find((c) => c.caseId === testCase.id)!;

    if (!result.metrics) continue;

    for (const documentId of new Set(testCase.outdated?.map((o) => o.documentId))) {
      const marking =
        corpus.documents.find((d) => d.documentId === documentId)!.marking ??
        "none";
      const entry = totals.get(marking) ?? { labelled: 0, retrieved: 0, returned: 0 };
      const hits = result.chunks.filter(
        (c) => c.documentId === documentId && c.role === "outdated",
      );

      entry.labelled++;
      entry.retrieved += Number(hits.length > 0);
      entry.returned += Number(hits.some((c) => c.returned));
      totals.set(marking, entry);
    }
  }

  return [...totals].map(([marking, entry]) => ({ marking, ...entry }));
}

const jaccard = (a: string[], b: string[]) => {
  const union = new Set([...a, ...b]).size;

  return union === 0 ? 1 : new Set(a.filter((id) => b.includes(id))).size / union;
};

// How much one case's results moved between passes. Runs that could not be
// scored are left out.
export function stabilityOf(runs: RetrievalCaseResult[]) {
  const valid = runs.filter((run) => run.metrics);

  if (valid.length < 2) return null;

  const ids = valid.map((run) => run.chunks.map((c) => c.chunkId));
  const returned = valid.map((run) =>
    run.chunks.filter((c) => c.returned).map((c) => c.chunkId),
  );
  const pairs = ids.flatMap((_, i) =>
    ids.slice(i + 1).map((_, j) => [i, i + 1 + j] as const),
  );
  const seen = new Map<string, { ranks: number[]; scores: number[] }>();

  for (const run of valid) {
    for (const chunk of run.chunks) {
      const entry = seen.get(chunk.chunkId) ?? { ranks: [], scores: [] };
      entry.ranks.push(chunk.rank);
      entry.scores.push(chunk.rerankScore!);
      seen.set(chunk.chunkId, entry);
    }
  }

  const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
  const evidence = valid.map((run) => run.metrics!.returnedEvidenceRecall);

  return {
    validRuns: valid.length,
    meanTopKOverlap: mean(pairs.map(([a, b]) => jaccard(ids[a]!, ids[b]!)))!,
    returnedSetChanged: pairs.some(
      ([a, b]) => jaccard(returned[a]!, returned[b]!) < 1,
    ),
    evidenceRecallChanged: new Set(evidence).size > 1,
    maxRankShift: Math.max(0, ...[...seen.values()].map((e) => spread(e.ranks))),
    maxRerankScoreRange: Math.max(
      0,
      ...[...seen.values()].map((e) => spread(e.scores)),
    ),
  };
}

export async function runRetrievalEvaluation(
  corpus: Corpus,
  backend: RetrievalBackend,
  settings: RunSettings,
  { repeat = 1 }: { repeat?: number } = {},
) {
  const runId = randomUUID();
  const startedAt = new Date().toISOString();

  // Before any embedding is paid for.
  await assertIndexMatches(corpus, backend);
  const accessChecks = await checkAccess(corpus, backend);

  const passes: RetrievalCaseResult[][] = [];
  let minimumRerankScore: number | null = null;

  for (let pass = 1; pass <= repeat; pass++) {
    const results: RetrievalCaseResult[] = [];

    for (const testCase of corpus.cases) {
      const run = await runCase(testCase, corpus, backend, `${runId}-${pass}`);
      results.push(run.result);

      if (Number.isFinite(run.minimumRerankScore)) {
        minimumRerankScore = run.minimumRerankScore!;
      }
    }

    passes.push(results);
  }

  // The metrics are the first pass's; later ones show how much it moves.
  const first = passes[0]!;
  const summary = summarize(first, accessChecks);
  const cases = first.map((result, i) => ({
    ...result,
    stability: stabilityOf(passes.map((pass) => pass[i]!)),
  }));
  const allRuns = passes.flat();
  const stable = cases.flatMap((c) => c.stability ?? []);

  return {
    runId,
    startedAt,
    mode: settings.mode,
    dataset: {
      name: corpus.name,
      version: corpus.version,
      notice: corpus.notice,
      documents: corpus.documents.length,
      chunks: corpus.chunks.length,
      sha256: settings.corpusSha256 ?? null,
    },
    codeRevision: settings.codeRevision ?? null,
    search: {
      indexName: settings.indexName,
      topK: TOP_K,
      kNearestNeighbors: TOP_K,
      queryType: "semantic hybrid (keyword and vector)",
      semanticConfiguration: settings.semanticConfiguration,
      minimumRerankScore,
    },
    models: {
      embeddingDeployment: settings.embeddingModel,
      embeddingDimensions: 1536,
      llm: null,
    },
    // Unauthorized retrieval or a wrong filter, in any pass.
    accessControlPassed:
      allRuns.every((run) => run.unauthorizedChunkIds.length === 0) &&
      summary.accessChecksWithUnauthorized === 0 &&
      summary.accessChecksWithMissing === 0,
    // Errors, invalid and unauthorized results over every pass.
    failedRuns: allRuns.filter((run) => run.status !== "completed").length,
    repeat,
    summary,
    categories: summarizeCategories(first),
    outdatedByMarking: summarizeMarkings(corpus, first),
    stability:
      stable.length === 0
        ? null
        : {
            cases: stable.length,
            meanTopKOverlap: mean(stable.map((s) => s.meanTopKOverlap)),
            casesWithReturnedSetChange: stable.filter((s) => s.returnedSetChanged).length,
            casesWithEvidenceRecallChange: stable.filter((s) => s.evidenceRecallChanged).length,
            maxRankShift: Math.max(...stable.map((s) => s.maxRankShift)),
            maxRerankScoreRange: Math.max(...stable.map((s) => s.maxRerankScoreRange)),
          },
    accessChecks,
    cases,
    laterPasses: passes.slice(1),
  };
}

export type RetrievalReport = Awaited<
  ReturnType<typeof runRetrievalEvaluation>
>;
