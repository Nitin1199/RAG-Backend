// Scores one case's retrieval. Pure: no configuration and no service.
//
// "Retrieved" is what the search service returned in its top K. "Returned" is
// what searchDocuments passed on after the rerank threshold and deduplication.
import { normalizeText } from "./retrieval/corpus";

export interface Evidence {
  documentId: string;
  quote: string;
}

export interface ScoredChunk {
  chunkId: string;
  documentId: string;
  rank: number;
  score: number | null;
  rerankScore: number | null;
  returned: boolean;
  inContext: boolean;
  // Indexes into the case's expected evidence.
  evidence: number[];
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
  evidence: Evidence[],
  topK: number,
): ScoredChunk[] {
  const seen = new Set<string>();

  return retrieved.slice(0, topK).map((match, index) => {
    // A repeated chunk earns nothing a second time.
    const repeated = seen.has(match.chunkId);
    seen.add(match.chunkId);
    const content = normalizeText(match.content);

    return {
      chunkId: match.chunkId,
      documentId: match.documentId,
      rank: index + 1,
      score: match.score ?? null,
      rerankScore: match.rerankScore ?? null,
      returned: !repeated && returnedIds.has(match.chunkId),
      inContext: !repeated && contextIds.has(match.chunkId),
      evidence: repeated
        ? []
        : evidence.flatMap((item, i) =>
            item.documentId === match.documentId &&
            content.includes(normalizeText(item.quote))
              ? [i]
              : [],
          ),
    };
  });
}

const ratio = (part: number, whole: number) =>
  whole > 0 ? part / whole : null;

// Precision@K divides by K: a slot that search left empty counts against it.
export function scoreCase(
  chunks: ScoredChunk[],
  evidence: Evidence[],
  topK: number,
): CaseMetrics {
  const answerable = evidence.length > 0;
  const expected = new Set(evidence.map((item) => item.documentId));
  const relevant = chunks.filter((chunk) => chunk.evidence.length > 0);
  const returned = relevant.filter((chunk) => chunk.returned);
  const inContext = returned.filter((chunk) => chunk.inContext);

  const found = (list: ScoredChunk[]) =>
    new Set(list.flatMap((chunk) => chunk.evidence));
  const documentsIn = (list: ScoredChunk[]) =>
    new Set(
      list.map((chunk) => chunk.documentId).filter((id) => expected.has(id)),
    ).size;
  const onlyAnswerable = (value: number) => (answerable ? value : null);
  const evidenceRecall = (list: ScoredChunk[]) =>
    ratio(found(list).size, evidence.length);

  const keptEvidence = found(returned);

  return {
    documentRecallAtK: ratio(documentsIn(chunks), expected.size),
    documentPrecisionAtK: onlyAnswerable(
      chunks.filter((chunk) => expected.has(chunk.documentId)).length / topK,
    ),
    documentHit: answerable ? documentsIn(chunks) > 0 : null,
    chunkRecallAtK: evidenceRecall(chunks),
    chunkPrecisionAtK: onlyAnswerable(relevant.length / topK),
    chunkPrecisionOfRetrieved: answerable
      ? ratio(relevant.length, chunks.length)
      : null,
    returnedDocumentRecall: ratio(
      documentsIn(chunks.filter((chunk) => chunk.returned)),
      expected.size,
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
      : !chunks.some((chunk) => chunk.returned),
  };
}

export const mean = (values: (number | null)[]): number | null => {
  const numbers = values.filter((value) => value !== null);

  return ratio(
    numbers.reduce((sum, value) => sum + value, 0),
    numbers.length,
  );
};
