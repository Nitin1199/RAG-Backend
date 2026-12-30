import { randomUUID } from "node:crypto";

import { askQuestion } from "../services/ragService";
import type { UserContext } from "../interfaces/userContext";

import { answerEvaluationDataset } from "./answerEvaluationDataset";
import { classifyAnswer } from "./refusalClassifier";

export type AnswerEvaluationResult = {
  caseId: string;
  question: string;
  // "refused" and "context-overflow" are told apart from "completed" by the
  // answer text.
  status:
    | "completed"
    | "refused"
    | "context-overflow"
    | "truncated"
    | "failed";
  answer?: string;
  isAnswerable: boolean;
  model?: string | null;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  } | null;
  durationMs?: number | null;
  truncated?: boolean;
  sources?: Awaited<ReturnType<typeof askQuestion>>["sources"];
  error?: string;
};

export function answerStatus(
  answer: string,
  truncated?: boolean,
): AnswerEvaluationResult["status"] {
  const classification = classifyAnswer(answer);

  if (classification === "refusal") return "refused";
  if (classification === "context_budget") return "context-overflow";

  return truncated ? "truncated" : "completed";
}

export async function runAnswerEvaluation(userContext: UserContext) {
  const runId = randomUUID();
  const startedAt = new Date().toISOString();

  const results: AnswerEvaluationResult[] = [];

  console.log("\n========================================");
  console.log("ANSWER EVALUATION RUN");
  console.log("========================================");
  console.log(`Run ID: ${runId}`);
  console.log(`Started At: ${startedAt}`);

  for (const evaluationCase of answerEvaluationDataset) {
    console.log("\n========================================");
    console.log(`Evaluating: ${evaluationCase.id}`);
    console.log("========================================");

    console.log("\nQuestion:");
    console.log(evaluationCase.question);

    try {
      const response = await askQuestion(
        evaluationCase.question,
        userContext,
        undefined,
        `answer-evaluation-${runId}-${evaluationCase.id}`,
      );

      const status = answerStatus(response.answer, response.truncated);

      console.log("\nGenerated Answer:");
      console.log(response.answer);

      console.log("\nExpected Key Points:");
      console.log(evaluationCase.expectedKeyPoints);

      console.log("\nUnacceptable Claims:");
      console.log(evaluationCase.unacceptableClaims);

      console.log("\nRetrieved Sources:");
      console.dir(response.sources, { depth: null });

      console.log("\nGeneration Metadata:");
      console.dir({
        status,
        model: response.model ?? null,
        usage: response.usage ?? null,
        durationMs: response.durationMs ?? null,
        truncated: response.truncated ?? false,
      });

      results.push({
        caseId: evaluationCase.id,
        question: evaluationCase.question,
        status,
        answer: response.answer,
        isAnswerable: evaluationCase.isAnswerable,
        model: response.model ?? null,
        usage: response.usage ?? null,
        durationMs: response.durationMs ?? null,
        truncated: response.truncated ?? false,
        sources: response.sources,
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";

      console.error(`Evaluation failed for ${evaluationCase.id}:`, error);

      results.push({
        caseId: evaluationCase.id,
        question: evaluationCase.question,
        status: "failed",
        isAnswerable: evaluationCase.isAnswerable,
        error: errorMessage,
      });
    }
  }

  return {
    runId,
    startedAt,
    results,
  };
}
