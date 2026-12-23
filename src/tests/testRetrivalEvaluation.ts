
import { runRetrievalEvaluation } from "../evaluation/runRetrievalEvaluation";
import type { UserContext } from "../interfaces/userContext";

// Use the same test context you use when testing /api/chat.
const userContext: UserContext = {
  userId: "user-001",
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: ["engineering-team", "ai-project"],
};

async function main() {
  try {
    await runRetrievalEvaluation(userContext);
  } catch (error) {
    console.error("Retrieval evaluation failed:", error);
    process.exitCode = 1;
  }
}

main();
