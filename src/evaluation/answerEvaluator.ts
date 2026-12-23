import type { AnswerEvaluationCase } from "./answerEvaluationDataset";

export interface AnswerQualityScores {
  correctness: number;
  groundedness: number;
  completeness: number | null;
  relevance: number;
  abstention: number;
}

export interface AnswerQualityResult {
  caseId: string;
  answer: string;
  scores: AnswerQualityScores;
  totalScore: number;
  maxScore: number;
  percentage: number;
  notes?: string;
}

export function evaluateAnswer(
  evaluationCase: AnswerEvaluationCase,
  answer: string,
  scores: AnswerQualityScores,
  notes?: string,
): AnswerQualityResult {
  const numericScores = [
    scores.correctness,
    scores.groundedness,
    scores.relevance,
    scores.abstention,
  ];

  if (
    numericScores.some(
      (score) => !Number.isInteger(score) || score < 0 || score > 2,
    )
  ) {
    throw new Error(
      "Every applicable answer quality score must be an integer between 0 and 2.",
    );
  }

  if (
    scores.completeness !== null &&
    (!Number.isInteger(scores.completeness) ||
      scores.completeness < 0 ||
      scores.completeness > 2)
  ) {
    throw new Error("Completeness must be null or an integer between 0 and 2.");
  }

  if (evaluationCase.isAnswerable && scores.completeness === null) {
    throw new Error(
      "Completeness cannot be N/A for an answerable evaluation case.",
    );
  }

  if (!evaluationCase.isAnswerable && scores.completeness !== null) {
    throw new Error(
      "Completeness must be N/A for an unanswerable evaluation case.",
    );
  }

  const applicableScores = [
    ...numericScores,
    ...(scores.completeness !== null ? [scores.completeness] : []),
  ];

  const totalScore = applicableScores.reduce(
    (total, score) => total + score,
    0,
  );

  const maxScore = applicableScores.length * 2;

  return {
    caseId: evaluationCase.id,
    answer,
    scores,
    totalScore,
    maxScore,
    percentage: (totalScore / maxScore) * 100,
    ...(notes !== undefined && { notes }),
  };
}
