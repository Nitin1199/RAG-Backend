import "./helpers/testEnv";

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";

import { CONTEXT_BUDGET_ANSWER, DOCUMENT_REFUSAL_ANSWER } from "../evaluation/refusalClassifier";
import { generateAnswerEvaluationReport } from "../evaluation/answerEvaluationReport";
import { manualAnswerScorecard } from "../evaluation/manualAnswerScores";
import type { AnswerEvaluationResult } from "../evaluation/runAnswerEvaluation";
import { NO_KNOWLEDGE_ANSWER } from "../prompts/ragPrompt";

const { answerStatus } = await import("../evaluation/runAnswerEvaluation");

afterEach(() => mock.restoreAll());

const result = (
  caseId: string,
  isAnswerable: boolean,
  answer: string,
  model: string | null = "model",
): AnswerEvaluationResult => ({
  caseId,
  question: "q",
  isAnswerable,
  answer,
  model,
  status: answerStatus(answer),
});

const run = (runId: string) => ({
  runId,
  startedAt: "2026-01-01T00:00:00.000Z",
  results: [
    result("eval-001", true, "An answer."),
    // A model wrote these refusals, one on each answer path.
    result("eval-003", false, DOCUMENT_REFUSAL_ANSWER),
    result("eval-005", false, NO_KNOWLEDGE_ANSWER),
  ],
});

const scores = (runId: string) => ({
  runId,
  scores: manualAnswerScorecard.scores.filter(({ caseId }) =>
    ["eval-001", "eval-003", "eval-005"].includes(caseId),
  ),
});

describe("answer status", () => {
  it("comes from the answer text, not from the model name", () => {
    assert.equal(answerStatus("An answer."), "completed");
    assert.equal(answerStatus("An answer.", true), "truncated");
    assert.equal(answerStatus(DOCUMENT_REFUSAL_ANSWER), "refused");
    assert.equal(answerStatus(NO_KNOWLEDGE_ANSWER), "refused");
    assert.equal(answerStatus(CONTEXT_BUDGET_ANSWER), "context-overflow");
  });
});

describe("answer evaluation report", () => {
  it("counts correct refusals of unanswerable questions as expected", () => {
    const { executionSummary, reliabilitySummary } =
      generateAnswerEvaluationReport(run("run-1"));

    assert.equal(executionSummary.refused, 2);
    assert.equal(reliabilitySummary.correctAbstentions, 2);
    assert.equal(reliabilitySummary.expectedOutcomeRate, 100);
  });

  it("has no quality scores until the run is scored", () => {
    const { qualitySummary } = generateAnswerEvaluationReport(run("run-1"));

    assert.equal(qualitySummary.scoredCases, 0);
    assert.equal(qualitySummary.overallPercentage, null);
  });

  it("applies scores given for this run", () => {
    const report = generateAnswerEvaluationReport(
      run("run-1"),
      scores("run-1"),
    );

    assert.equal(report.runId, "run-1");
    assert.equal(report.qualitySummary.scoredCases, 3);
  });

  it("never applies the scores of another run", () => {
    assert.throws(
      () => generateAnswerEvaluationReport(run("run-2"), scores("run-1")),
      /belongs to run run-1/,
    );
    assert.throws(
      () =>
        generateAnswerEvaluationReport(run("run-2"), manualAnswerScorecard),
      /belongs to run unrecorded-historical-run/,
    );
  });
});
