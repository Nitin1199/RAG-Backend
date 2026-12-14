
import { askQuestion } from "../services/ragService";
import type { UserContext } from "../interfaces/userContext";

// Same mock user as the auth middleware.
const testUser: UserContext = {
  userId: "user-001",
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: ["engineering-team", "ai-project"],
};

async function testRagConversation() {
  try {
    let conversationId: string | undefined;

    // First question
    console.log("\n========== QUESTION 1 ==========");

    const response1 = await askQuestion(
      "What is Azure AI Search?",
      testUser
    );

    conversationId = response1.conversationId;

    console.log("Conversation ID:", conversationId);
    console.log("Answer:", response1.answer);

    // Follow-up question using the same conversation
    console.log("\n========== QUESTION 2 ==========");

    const response2 = await askQuestion(
      "What are its benefits?",
      testUser,
      conversationId
    );

    console.log(
      "Conversation ID:",
      response2.conversationId
    );

    console.log("Answer:", response2.answer);

    // Another follow-up question
    // console.log("\n========== QUESTION 3 ==========");

    // const response3 = await askQuestion(
    //   "How does it support vector search?",
    //   testUser,
    //   conversationId
    // );

    // console.log("Answer:", response3.answer);

  } catch (error) {
    console.error("RAG conversation test failed:", error);
  }
}

testRagConversation();
