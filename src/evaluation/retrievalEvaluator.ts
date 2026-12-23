
import type { EvaluationCase } from "./evaluationDataset";

export interface RetrievalEvaluationResult {
  caseId: string;
  retrievedDocumentIds: string[];
  expectedDocumentIds: string[];
  relevantDocumentIds: string[];
  documentPrecision: number | null;
  recallAtK: number | null;
  hit: boolean | null;
  rejectionCorrect: boolean | null;
}

export function evaluateRetrieval(
  evaluationCase: EvaluationCase,
  retrievedDocumentIds: string[],
): RetrievalEvaluationResult {
  // Remove duplicate document IDs because multiple chunks
  // may belong to the same document.
  const uniqueRetrievedIds = [...new Set(retrievedDocumentIds)];
  const uniqueExpectedIds = [...new Set(
    evaluationCase.expectedDocumentIds,
  )];

  const expectedSet = new Set(uniqueExpectedIds);

  const relevantDocumentIds = uniqueRetrievedIds.filter(
    (documentId) => expectedSet.has(documentId),
  );

  // Precision only applies to answerable cases. Unanswerable ones are
  // measured by rejectionCorrect instead.
  const documentPrecision = evaluationCase.isAnswerable
    ? uniqueRetrievedIds.length > 0
      ? relevantDocumentIds.length / uniqueRetrievedIds.length
      : 0
    : null;

  const recallAtK = evaluationCase.isAnswerable
    ? uniqueExpectedIds.length > 0
      ? relevantDocumentIds.length / uniqueExpectedIds.length
      : 0
    : null;

  const hit = evaluationCase.isAnswerable
    ? relevantDocumentIds.length > 0
    : null;

  const rejectionCorrect = !evaluationCase.isAnswerable
    ? uniqueRetrievedIds.length === 0
    : null;

  return {
    caseId: evaluationCase.id,
    retrievedDocumentIds: uniqueRetrievedIds,
    expectedDocumentIds: uniqueExpectedIds,
    relevantDocumentIds,
    documentPrecision,
    recallAtK,
    hit,
    rejectionCorrect,
  };
}
