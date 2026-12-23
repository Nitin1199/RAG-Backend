import { searchDocuments } from "../services/vectorSearchService";
import type { UserContext } from "../interfaces/userContext";

import { evaluationDataset } from "./evaluationDataset";
import {
  evaluateRetrieval,
  type RetrievalEvaluationResult,
} from "./retrievalEvaluator";

const TOP_K = 8;

export async function runRetrievalEvaluation(
  userContext: UserContext,
): Promise<RetrievalEvaluationResult[]> {
  const results: RetrievalEvaluationResult[] = [];

  for (const evaluationCase of evaluationDataset) {
    console.log(`\nEvaluating: ${evaluationCase.id}`);

    const searchResults = await searchDocuments(
      evaluationCase.question,
      userContext,
      TOP_K,
      `evaluation-${evaluationCase.id}`,
    );

    console.log(`\nRetrieved chunks for ${evaluationCase.id}:`);

    for (const result of searchResults) {
      console.log({
        documentId: result.document.documentId,
        title: result.document.title,
        rerankScore: result.rerankScore,
        content: result.document.content,
      });
    }

    // searchDocuments returns chunks. Convert them into document IDs.
    const retrievedDocumentIds = searchResults.map(
      (result) => result.document.documentId,
    );

    const evaluationResult = evaluateRetrieval(
      evaluationCase,
      retrievedDocumentIds,
    );

    results.push(evaluationResult);

    console.log({
      caseId: evaluationResult.caseId,
      retrievedDocumentIds: evaluationResult.retrievedDocumentIds,
      expectedDocumentIds: evaluationResult.expectedDocumentIds,
      relevantDocumentIds: evaluationResult.relevantDocumentIds,
      documentPrecision: evaluationResult.documentPrecision,
      recallAtK: evaluationResult.recallAtK,
      hit: evaluationResult.hit,
      rejectionCorrect: evaluationResult.rejectionCorrect,
    });
  }

  printEvaluationSummary(results);

  return results;
}

function printEvaluationSummary(results: RetrievalEvaluationResult[]): void {
  const answerableResults = results.filter(
    (result) => result.documentPrecision !== null,
  );

  const unanswerableResults = results.filter(
    (result) => result.rejectionCorrect !== null,
  );

  const average = (values: number[]): number =>
    values.length > 0
      ? values.reduce((sum, value) => sum + value, 0) / values.length
      : 0;

  const precision = average(
    answerableResults.map((result) => result.documentPrecision!),
  );

  const recall = average(answerableResults.map((result) => result.recallAtK!));

  const hitRate = average(
    answerableResults.map((result) => (result.hit ? 1 : 0)),
  );

  const rejectionAccuracy = average(
    unanswerableResults.map((result) => (result.rejectionCorrect ? 1 : 0)),
  );

  console.log("\n========== RETRIEVAL EVALUATION SUMMARY ==========");

  console.table({
    "Average Precision": Number(precision.toFixed(3)),
    "Average Recall": Number(recall.toFixed(3)),
    "Hit Rate": Number(hitRate.toFixed(3)),
    "Rejection Accuracy": Number(rejectionAccuracy.toFixed(3)),
    "Answerable Cases": answerableResults.length,
    "Unanswerable Cases": unanswerableResults.length,
    "Total Cases": results.length,
  });

  console.log("==================================================");
}
