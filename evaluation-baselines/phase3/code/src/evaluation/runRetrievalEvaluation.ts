// Retrieval-only evaluation. No LLM, Cosmos DB or conversation is involved.
// The search itself is passed in, so this module loads no configuration.
import { randomUUID } from "node:crypto";

import { buildAuthorizationFilter } from "../utils/authorizationFilter";
import { describeError } from "../utils/safeError";
import { selectContext } from "./retrieval/context";
import {
  mayRead,
  type Corpus,
  type EvaluationUser,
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
}

export interface RetrievalCaseResult {
  caseId: string;
  category: RetrievalCase["category"];
  description: string;
  status: "completed" | "error" | "unauthorized";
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
  const evidence = testCase.expectedEvidence;
  const base = {
    caseId: testCase.id,
    category: testCase.category,
    description: testCase.description,
    originalQuestion: testCase.question,
    searchQuery,
    rewriteSource: testCase.rewriteSource ?? null,
    expectedDocumentIds: [...new Set(evidence.map((item) => item.documentId))],
    readableChunks: corpus.chunks.filter((c) => mayRead(testCase.user, c))
      .length,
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
      evidence,
      TOP_K,
    );

    const result: RetrievalCaseResult = {
      ...base,
      status: unauthorizedChunkIds.length > 0 ? "unauthorized" : "completed",
      chunks,
      metrics: scoreCase(chunks, evidence, TOP_K),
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
  const average = (value: (m: CaseMetrics) => number | boolean | null) =>
    mean(
      scored.map((m) => {
        const v = value(m);
        return v === null ? null : Number(v);
      }),
    );
  const total = (value: (m: CaseMetrics) => unknown[]) =>
    scored.reduce((sum, m) => sum + value(m).length, 0);

  return {
    totalCases: cases.length,
    successfulCases: cases.filter((c) => c.status === "completed").length,
    failedCases: cases.filter((c) => c.status !== "completed").length,
    errorCases: cases.filter((c) => c.status === "error").length,
    // Answerable cases where top K covers everything the user may read.
    casesWithinTopK: cases.filter(
      (c) => c.expectedDocumentIds.length > 0 && c.readableChunks <= TOP_K,
    ).length,
    documentRecallAtK: average((m) => m.documentRecallAtK),
    documentPrecisionAtK: average((m) => m.documentPrecisionAtK),
    documentHitRate: average((m) => m.documentHit),
    chunkRecallAtK: average((m) => m.chunkRecallAtK),
    chunkPrecisionAtK: average((m) => m.chunkPrecisionAtK),
    chunkPrecisionOfRetrieved: average((m) => m.chunkPrecisionOfRetrieved),
    returnedDocumentRecall: average((m) => m.returnedDocumentRecall),
    returnedEvidenceRecall: average((m) => m.returnedEvidenceRecall),
    relevantChunksRetrieved: total((m) => m.relevantRetrievedChunkIds),
    relevantChunksLostToThreshold: total((m) => m.thresholdLostChunkIds),
    evidenceItemsLostToThreshold: total((m) => m.thresholdLostEvidence),
    contextRetention: average((m) => m.contextRetention),
    contextEvidenceRecall: average((m) => m.contextEvidenceRecall),
    rejectionAccuracy: average((m) => m.rejectionCorrect),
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

export async function runRetrievalEvaluation(
  corpus: Corpus,
  backend: RetrievalBackend,
  settings: RunSettings,
) {
  const runId = randomUUID();
  const startedAt = new Date().toISOString();

  // Before any embedding is paid for.
  await assertIndexMatches(corpus, backend);
  const accessChecks = await checkAccess(corpus, backend);

  const cases: RetrievalCaseResult[] = [];
  let minimumRerankScore: number | null = null;

  for (const testCase of corpus.cases) {
    const run = await runCase(testCase, corpus, backend, runId);
    cases.push(run.result);
    minimumRerankScore = run.minimumRerankScore ?? minimumRerankScore;
  }

  const summary = summarize(cases, accessChecks);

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
    },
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
    // Unauthorized retrieval or a wrong filter, and nothing else.
    accessControlPassed:
      summary.unauthorizedCases === 0 &&
      summary.accessChecksWithUnauthorized === 0 &&
      summary.accessChecksWithMissing === 0,
    summary,
    accessChecks,
    cases,
  };
}

export type RetrievalReport = Awaited<
  ReturnType<typeof runRetrievalEvaluation>
>;
