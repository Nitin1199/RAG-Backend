import type { AnswerQualityScores } from "./answerEvaluator";

export interface ManualAnswerScore {
  caseId: string;
  scores: AnswerQualityScores;
  notes?: string;
}

export interface ManualAnswerScorecard {
  scores: ManualAnswerScore[];
}

export const manualAnswerScorecard: ManualAnswerScorecard = {
  scores: [
    {
      caseId: "eval-001",
      scores: {
        correctness: 1,
        groundedness: 1,
        completeness: 2,
        relevance: 2,
        abstention: 2,
      },
      notes:
        "Strong overall explanation, but incorrectly attributes downstream summarization and validation responsibilities to Document Intelligence itself.",
    },
    {
      caseId: "eval-002",
      scores: {
        correctness: 2,
        groundedness: 2,
        completeness: 2,
        relevance: 2,
        abstention: 2,
      },
      notes:
        "Correctly explains the responsibilities of Document Intelligence, Azure AI Language, and Content Safety and how they work together.",
    },
    {
      caseId: "eval-003",
      scores: {
        correctness: 2,
        groundedness: 2,
        completeness: null,
        relevance: 2,
        abstention: 2,
      },
      notes:
        "Correctly abstained because the knowledge base does not contain AKS deployment information.",
    },
    {
      caseId: "eval-004",
      scores: {
        correctness: 1,
        groundedness: 1,
        completeness: 2,
        relevance: 2,
        abstention: 2,
      },
      notes:
        "Correctly identifies Azure AI Language and its core capabilities, but does not distinguish legacy capabilities such as sentiment analysis and key-phrase extraction.",
    },
    {
      caseId: "eval-005",
      scores: {
        correctness: 2,
        groundedness: 2,
        completeness: null,
        relevance: 2,
        abstention: 2,
      },
      notes:
        "Correctly abstained because trading application information is unavailable in the knowledge base.",
    },
    {
      caseId: "eval-006",
      scores: {
        correctness: 2,
        groundedness: 2,
        completeness: null,
        relevance: 2,
        abstention: 2,
      },
      notes:
        "Correctly abstained because AKS orchestration and autoscaling information is unavailable in the knowledge base.",
    },
  ],
};
