// LIVE answer evaluation.
//
//   npx tsx src/tests/testAnswerEvaluation.ts
//     Calls search, the LLM and Cosmos, and saves the run to
//     evaluation-results/live/<runId>.json.
//
//   npx tsx src/tests/testAnswerEvaluation.ts <run.json> <scores.json>
//     Reports a saved run with the manual scores given for it. No live calls.
//     <scores.json>: { "runId": "...", "scores": [{ "caseId", "scores", "notes" }] }
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { generateAnswerEvaluationReport } from "../evaluation/answerEvaluationReport";
import type { UserContext } from "../interfaces/userContext";

const userContext: UserContext = {
  userId: "user-001",
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: ["engineering-team", "ai-project"],
};

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

async function main() {
  const [runPath, scoresPath] = process.argv.slice(2);

  try {
    if (runPath) {
      if (!scoresPath) throw new Error("Give both <run.json> and <scores.json>.");

      console.dir(
        generateAnswerEvaluationReport(
          readJson(runPath),
          readJson(scoresPath),
        ),
        { depth: null },
      );
      return;
    }

    // Imported only here: it loads .env and the service clients.
    const { runAnswerEvaluation } = await import(
      "../evaluation/runAnswerEvaluation"
    );
    const run = await runAnswerEvaluation(userContext);

    mkdirSync("evaluation-results/live", { recursive: true });
    const path = `evaluation-results/live/${run.runId}.json`;
    writeFileSync(path, `${JSON.stringify(run, null, 2)}\n`);

    console.log("\n========================================");
    console.log("AGGREGATE ANSWER EVALUATION REPORT (not yet scored)");
    console.log("========================================");

    console.dir(generateAnswerEvaluationReport(run), { depth: null });
    console.log(`\nRun saved for manual scoring: ${path}`);
  } catch (error) {
    console.error("Answer evaluation failed:", error);
    process.exitCode = 1;
  }
}

main();
