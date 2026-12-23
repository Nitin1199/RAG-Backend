import { runAnswerEvaluation } from "../evaluation/runAnswerEvaluation";
import type { UserContext } from "../interfaces/userContext";

import { manualAnswerScorecard } from "../evaluation/manualAnswerScores";
import { generateAnswerEvaluationReport } from "../evaluation/answerEvaluationReport";

const userContext: UserContext = {
  userId: "user-001",
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: ["engineering-team", "ai-project"],
};

async function main() {
  try {
    const run = await runAnswerEvaluation(userContext);

    console.log("\n========================================");
    console.log("ANSWER EVALUATION EXECUTION");
    console.log("========================================");

    console.log(`Run ID: ${run.runId}`);
    console.dir(run.results, { depth: null });

    const evaluationReport = generateAnswerEvaluationReport(
      run,
      manualAnswerScorecard,
    );

    console.log("\n========================================");
    console.log("AGGREGATE ANSWER EVALUATION REPORT");
    console.log("========================================");

    console.dir(evaluationReport, { depth: null });
  } catch (error) {
    console.error("Answer evaluation failed:", error);
    process.exitCode = 1;
  }
}

main();
