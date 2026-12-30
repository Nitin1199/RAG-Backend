import { answerEvaluationDataset } from "./answerEvaluationDataset";
import { evaluateAnswer } from "./answerEvaluator";

import type { AnswerQualityScores } from "./answerEvaluator";
import type { AnswerEvaluationResult } from "./runAnswerEvaluation";
import type { ManualAnswerScorecard } from "./manualAnswerScores";

type AnswerEvaluationRun = {
  runId: string;
  startedAt: string;
  results: AnswerEvaluationResult[];
};

type EvaluationDimension = keyof AnswerQualityScores;

const dimensions: EvaluationDimension[] = [
  "correctness",
  "groundedness",
  "completeness",
  "relevance",
  "abstention",
];

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export function generateAnswerEvaluationReport(
  run: AnswerEvaluationRun,
  // Left out until this run's answers have been scored.
  scorecard: ManualAnswerScorecard = { runId: run.runId, scores: [] },
) {
  if (scorecard.runId !== run.runId) {
    throw new Error(
      `The manual scorecard belongs to run ${scorecard.runId}, not to run ${run.runId}. Scores apply only to the answers they were given for.`,
    );
  }

  const isScored = scorecard.scores.length > 0;

  const scoreMap = new Map(
    scorecard.scores.map((entry) => [entry.caseId, entry]),
  );

  if (scoreMap.size !== scorecard.scores.length) {
    throw new Error("Duplicate case IDs found in the manual scorecard.");
  }

  const resultIds = new Set(run.results.map((result) => result.caseId));

  for (const score of scorecard.scores) {
    if (!resultIds.has(score.caseId)) {
      throw new Error(
        `Scorecard contains an unknown evaluation case: ${score.caseId}`,
      );
    }
  }

  const evaluatedCases: {
    caseId: string;
    status: AnswerEvaluationResult["status"];
    evaluation: ReturnType<typeof evaluateAnswer>;
  }[] = [];

  for (const result of run.results) {
    // Failed and truncated generations are reported separately.
    // They are not included in answer-quality scoring.
    if (
      !isScored ||
      (result.status !== "completed" && result.status !== "refused")
    ) {
      continue;
    }

    const manualScore = scoreMap.get(result.caseId);

    if (!manualScore) {
      throw new Error(
        `Missing manual score for evaluation case: ${result.caseId}`,
      );
    }

    if (result.answer === undefined) {
      throw new Error(
        `Missing generated answer for evaluation case: ${result.caseId}`,
      );
    }

    const evaluationCase = answerEvaluationDataset.find(
      (item) => item.id === result.caseId,
    );

    if (!evaluationCase) {
      throw new Error(
        `Evaluation dataset does not contain case: ${result.caseId}`,
      );
    }

    const evaluation = evaluateAnswer(
      evaluationCase,
      result.answer,
      manualScore.scores,
      manualScore.notes,
    );

    evaluatedCases.push({
      caseId: result.caseId,
      status: result.status,
      evaluation,
    });
  }

  const totalScore = evaluatedCases.reduce(
    (total, item) => total + item.evaluation.totalScore,
    0,
  );

  const maxScore = evaluatedCases.reduce(
    (total, item) => total + item.evaluation.maxScore,
    0,
  );

  const dimensionAverages = Object.fromEntries(
    dimensions.map((dimension) => {
      const applicableScores = evaluatedCases
        .map((item) => item.evaluation.scores[dimension])
        .filter((score): score is number => score !== null);

      const averageScore =
        applicableScores.length > 0
          ? applicableScores.reduce((total, score) => total + score, 0) /
            applicableScores.length
          : null;

      return [
        dimension,
        {
          averageScore: averageScore === null ? null : round(averageScore),
          percentage:
            averageScore === null ? null : round((averageScore / 2) * 100),
          scoredCases: applicableScores.length,
        },
      ];
    }),
  ) as Record<
    EvaluationDimension,
    {
      averageScore: number | null;
      percentage: number | null;
      scoredCases: number;
    }
  >;

  const answerableCases = run.results.filter((result) => result.isAnswerable);

  const unanswerableCases = run.results.filter(
    (result) => !result.isAnswerable,
  );

  const answerableCompleted = answerableCases.filter(
    (result) => result.status === "completed",
  ).length;

  const correctAbstentions = unanswerableCases.filter(
    (result) => result.status === "refused",
  ).length;

  const expectedOutcomeCases = answerableCompleted + correctAbstentions;

  const expectedOutcomeRate =
    run.results.length > 0
      ? round((expectedOutcomeCases / run.results.length) * 100)
      : null;

  // A refusal written by a model used tokens and time too.
  const generatedResults = run.results.filter((result) => result.model != null);

  const totalPromptTokens = generatedResults.reduce(
    (total, result) => total + (result.usage?.promptTokens ?? 0),
    0,
  );

  const totalCompletionTokens = generatedResults.reduce(
    (total, result) => total + (result.usage?.completionTokens ?? 0),
    0,
  );

  const totalTokens = generatedResults.reduce(
    (total, result) => total + (result.usage?.totalTokens ?? 0),
    0,
  );

  const durations = generatedResults
    .map((result) => result.durationMs)
    .filter((duration): duration is number => duration != null);

  const averageGenerationDurationMs =
    durations.length > 0
      ? durations.reduce((total, duration) => total + duration, 0) /
        durations.length
      : null;

  return {
    runId: run.runId,
    startedAt: run.startedAt,

    executionSummary: {
      total: run.results.length,
      completed: run.results.filter((result) => result.status === "completed")
        .length,
      refused: run.results.filter((result) => result.status === "refused")
        .length,
      contextOverflow: run.results.filter(
        (result) => result.status === "context-overflow",
      ).length,
      truncated: run.results.filter((result) => result.status === "truncated")
        .length,
      failed: run.results.filter((result) => result.status === "failed").length,
    },

    qualitySummary: {
      scoredCases: evaluatedCases.length,
      totalScore,
      maxScore,
      overallPercentage:
        maxScore > 0 ? round((totalScore / maxScore) * 100) : null,
      dimensionAverages,
    },

    generationSummary: {
      generatedCases: generatedResults.length,
      totalPromptTokens,
      totalCompletionTokens,
      totalTokens,
      averageGenerationDurationMs:
        averageGenerationDurationMs === null
          ? null
          : round(averageGenerationDurationMs),
    },

    evaluatedCases,

    reliabilitySummary: {
      answerableCases: answerableCases.length,
      answerableCompleted,
      answerableGenerationRate:
        answerableCases.length > 0
          ? round((answerableCompleted / answerableCases.length) * 100)
          : null,

      unanswerableCases: unanswerableCases.length,
      correctAbstentions,
      abstentionRate:
        unanswerableCases.length > 0
          ? round((correctAbstentions / unanswerableCases.length) * 100)
          : null,

      expectedOutcomeCases,
      expectedOutcomeRate,
    },
  };
}
