// Scores one case's retrieval. Pure: no configuration and no service.
//
// "Retrieved" is what the search service returned in its top K. "Returned" is
// what searchDocuments passed on after the rerank threshold and deduplication.
import { normalizeText } from "./retrieval/corpus";

export interface Evidence {
  documentId: string;
  quote: string;
}

// Met by any one of its quotes.
export interface Requirement {
  anyOf: Evidence[];
}

// What a case expects: a single quote, or alternatives.
export type Expected = Evidence | Requirement;

const quotesOf = (item: Expected) => ("anyOf" in item ? item.anyOf : [item]);

// Of a chunk, for one question.
export type ChunkRole = "supporting" | "outdated" | "distractor" | "neutral";

export interface Negatives {
  outdated?: Evidence[] | undefined;
  distractor?: Evidence[] | undefined;
}

export interface ScoredChunk {
  chunkId: string;
  documentId: string;
  rank: number;
  score: number | null;
  rerankScore: number | null;
  returned: boolean;
  inContext: boolean;
  // Indexes into the case's requirements.
  evidence: number[];
  role: ChunkRole;
}

export interface CaseMetrics {
  // Null on cases that expect no evidence.
  documentRecallAtK: number | null;
  documentPrecisionAtK: number | null;
  documentHit: boolean | null;
  chunkRecallAtK: number | null;
  chunkPrecisionAtK: number | null;
  chunkPrecisionOfRetrieved: number | null;
  returnedDocumentRecall: number | null;
  returnedEvidenceRecall: number | null;
  relevantRetrievedChunkIds: string[];
  thresholdLostChunkIds: string[];
  thresholdLostEvidence: number[];
  // Share of the relevant returned chunks that fit the context.
  contextRetention: number | null;
  contextEvidenceRecall: number | null;
  // Only on cases that expect no evidence: whether nothing was returned.
  rejectionCorrect: boolean | null;
  // Whether every requirement was met. Null on cases that expect none.
  completeRetrieved: boolean | null;
  completeReturned: boolean | null;
  firstSupportingRank: number | null;
  reciprocalRank: number | null;
  ndcgAtK: number | null;
  // Supporting chunks among those returned; null if none was returned.
  returnedPrecision: number | null;
  // Labelled chunks ranked above the first supporting one.
  wrongAboveSupporting: number | null;
  // Null on cases with no label of that kind.
  outdatedRetrieved: number | null;
  outdatedReturned: number | null;
  outdatedInContext: number | null;
  distractorRetrieved: number | null;
  distractorReturned: number | null;
  // Outdated evidence returned and no supporting chunk with it.
  outdatedOnlyReturned: boolean | null;
  // Returned chunks of old or draft documents that are not supporting.
  nonCurrentReturned: number;
  // Weakest supporting rerank score minus the threshold.
  lowestSupportingMargin: number | null;
  highestOtherRerankScore: number | null;
  // Whether some threshold would keep all supporting and drop all others.
  separable: boolean | null;
  returnedCount: number;
}

export interface ScoreOptions {
  negatives?: Negatives;
  // Supporting chunks the user could have been given, for the ideal ranking.
  supportingAvailable?: number;
  minimumRerankScore?: number;
  nonCurrentDocumentIds?: Set<string>;
}

export interface MatchInput {
  chunkId: string;
  documentId: string;
  content: string;
  score: number | undefined;
  rerankScore: number | undefined;
}

// The top K of the retrieved matches, marked with what happened to each.
export function markChunks(
  retrieved: MatchInput[],
  returnedIds: Set<string>,
  contextIds: Set<string>,
  evidence: Expected[],
  topK: number,
  negatives: Negatives = {},
): ScoredChunk[] {
  const seen = new Set<string>();

  return retrieved.slice(0, topK).map((match, index) => {
    // A repeated chunk earns nothing a second time.
    const repeated = seen.has(match.chunkId);
    seen.add(match.chunkId);
    const content = normalizeText(match.content);

    const carries = (item: Evidence) =>
      item.documentId === match.documentId &&
      content.includes(normalizeText(item.quote));
    const met = repeated
      ? []
      : evidence.flatMap((item, i) =>
          quotesOf(item).some(carries) ? [i] : [],
        );
    const role: ChunkRole = repeated
      ? "neutral"
      : met.length > 0
        ? "supporting"
        : negatives.outdated?.some(carries)
          ? "outdated"
          : negatives.distractor?.some(carries)
            ? "distractor"
            : "neutral";

    return {
      chunkId: match.chunkId,
      documentId: match.documentId,
      rank: index + 1,
      score: match.score ?? null,
      rerankScore: match.rerankScore ?? null,
      returned: !repeated && returnedIds.has(match.chunkId),
      inContext: !repeated && contextIds.has(match.chunkId),
      evidence: met,
      role,
    };
  });
}

const ratio = (part: number, whole: number) =>
  whole > 0 ? part / whole : null;

// Precision@K divides by K: a slot that search left empty counts against it.
export function scoreCase(
  chunks: ScoredChunk[],
  evidence: Expected[],
  topK: number,
  {
    negatives = {},
    supportingAvailable,
    minimumRerankScore,
    nonCurrentDocumentIds = new Set<string>(),
  }: ScoreOptions = {},
): CaseMetrics {
  const answerable = evidence.length > 0;
  // One entry per distinct set of documents that can satisfy a requirement.
  const expected = [
    ...new Map(
      evidence.map((item) => {
        const ids = [...new Set(quotesOf(item).map((q) => q.documentId))].sort();
        return [ids.join(), ids];
      }),
    ).values(),
  ];
  const expectedIds = new Set(expected.flat());
  const relevant = chunks.filter((chunk) => chunk.evidence.length > 0);
  const returned = relevant.filter((chunk) => chunk.returned);
  const inContext = returned.filter((chunk) => chunk.inContext);

  const found = (list: ScoredChunk[]) =>
    new Set(list.flatMap((chunk) => chunk.evidence));
  const documentsIn = (list: ScoredChunk[]) => {
    const ids = new Set(list.map((chunk) => chunk.documentId));

    return expected.filter((alternatives) =>
      alternatives.some((id) => ids.has(id)),
    ).length;
  };
  const onlyAnswerable = (value: number) => (answerable ? value : null);
  const evidenceRecall = (list: ScoredChunk[]) =>
    ratio(found(list).size, evidence.length);

  const keptEvidence = found(returned);
  const returnedChunks = chunks.filter((chunk) => chunk.returned);
  const others = chunks.filter((chunk) => chunk.evidence.length === 0);
  const firstRank = relevant[0]?.rank ?? null;

  const discount = (rank: number) => 1 / Math.log2(rank + 1);
  const ideal = Math.min(topK, supportingAvailable ?? relevant.length);
  const idealGain = Array.from({ length: ideal }, (_, i) => discount(i + 1))
    .reduce((sum, value) => sum + value, 0);
  const gain = relevant.reduce((sum, chunk) => sum + discount(chunk.rank), 0);

  const labelled = (role: "outdated" | "distractor", list: ScoredChunk[]) =>
    negatives[role]?.length
      ? list.filter((chunk) => chunk.role === role).length
      : null;
  const hasNegatives = Boolean(
    negatives.outdated?.length || negatives.distractor?.length,
  );

  const scores = (list: ScoredChunk[]) =>
    list.flatMap((chunk) => chunk.rerankScore ?? []);
  const supportingScores = scores(relevant);
  const otherScores = scores(others);

  return {
    documentRecallAtK: ratio(documentsIn(chunks), expected.length),
    documentPrecisionAtK: onlyAnswerable(
      chunks.filter((chunk) => expectedIds.has(chunk.documentId)).length / topK,
    ),
    documentHit: answerable ? documentsIn(chunks) > 0 : null,
    chunkRecallAtK: evidenceRecall(chunks),
    chunkPrecisionAtK: onlyAnswerable(relevant.length / topK),
    chunkPrecisionOfRetrieved: answerable
      ? ratio(relevant.length, chunks.length)
      : null,
    returnedDocumentRecall: ratio(
      documentsIn(returnedChunks),
      expected.length,
    ),
    returnedEvidenceRecall: evidenceRecall(returned),
    relevantRetrievedChunkIds: relevant.map((chunk) => chunk.chunkId),
    thresholdLostChunkIds: relevant
      .filter((chunk) => !chunk.returned)
      .map((chunk) => chunk.chunkId),
    // Evidence that no returned chunk has either.
    thresholdLostEvidence: [...found(relevant)].filter(
      (i) => !keptEvidence.has(i),
    ),
    contextRetention: ratio(inContext.length, returned.length),
    contextEvidenceRecall: evidenceRecall(inContext),
    rejectionCorrect: answerable
      ? null
      : returnedChunks.length === 0,
    completeRetrieved: answerable
      ? found(chunks).size === evidence.length
      : null,
    completeReturned: answerable
      ? keptEvidence.size === evidence.length
      : null,
    firstSupportingRank: firstRank,
    reciprocalRank: answerable ? (firstRank ? 1 / firstRank : 0) : null,
    ndcgAtK: answerable ? ratio(gain, idealGain) : null,
    returnedPrecision: answerable
      ? ratio(returned.length, returnedChunks.length)
      : null,
    wrongAboveSupporting:
      answerable && hasNegatives
        ? chunks.filter(
            (chunk) =>
              (chunk.role === "outdated" || chunk.role === "distractor") &&
              (firstRank === null || chunk.rank < firstRank),
          ).length
        : null,
    outdatedRetrieved: labelled("outdated", chunks),
    outdatedReturned: labelled("outdated", returnedChunks),
    outdatedInContext: labelled(
      "outdated",
      returnedChunks.filter((chunk) => chunk.inContext),
    ),
    distractorRetrieved: labelled("distractor", chunks),
    distractorReturned: labelled("distractor", returnedChunks),
    outdatedOnlyReturned:
      answerable && negatives.outdated?.length
        ? returned.length === 0 &&
          returnedChunks.some((chunk) => chunk.role === "outdated")
        : null,
    nonCurrentReturned: returnedChunks.filter(
      (chunk) =>
        chunk.evidence.length === 0 &&
        nonCurrentDocumentIds.has(chunk.documentId),
    ).length,
    lowestSupportingMargin:
      supportingScores.length > 0 && minimumRerankScore !== undefined
        ? Math.min(...supportingScores) - minimumRerankScore
        : null,
    highestOtherRerankScore:
      otherScores.length > 0 ? Math.max(...otherScores) : null,
    separable:
      supportingScores.length > 0 && otherScores.length > 0
        ? Math.min(...supportingScores) > Math.max(...otherScores)
        : null,
    returnedCount: returnedChunks.length,
  };
}

export const mean = (values: (number | null)[]): number | null => {
  const numbers = values.filter((value) => value !== null);

  return ratio(
    numbers.reduce((sum, value) => sum + value, 0),
    numbers.length,
  );
};
