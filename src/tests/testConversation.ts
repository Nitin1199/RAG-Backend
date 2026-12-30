import {
  createConversation,
  addMessage,
  getConversation,
  getRecentMessages,
  deleteConversation,
} from "../services/conversationService";

const TEST_USER_ID = "user-001";

// Reading a conversation checks the reader's document access.
const asReader = (userId: string) => ({
  userId,
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: [],
});

async function testConversation() {
  console.log("Creating conversation...");

  const conversation = await createConversation(TEST_USER_ID);

  console.log("Conversation ID:", conversation.id);

  // Add first exchange
  await addMessage(
    conversation.id,
    TEST_USER_ID,
    "user",
    "What is Azure AI Search?"
  );

  await addMessage(
    conversation.id,
    TEST_USER_ID,
    "assistant",
    "Azure AI Search is a cloud search service."
  );

  // Add follow-up exchange
  await addMessage(
    conversation.id,
    TEST_USER_ID,
    "user",
    "What are its benefits?"
  );

  await addMessage(
    conversation.id,
    TEST_USER_ID,
    "assistant",
    "It supports full-text search, vector search and hybrid search."
  );

  // Retrieve complete conversation
  const storedConversation = await getConversation(
    conversation.id,
    asReader(TEST_USER_ID)
  );

  console.log("\n========== CONVERSATION ==========");
  console.log(
    JSON.stringify(storedConversation, null, 2)
  );

  // Retrieve recent messages
  const history = await getRecentMessages(
    conversation.id,
    TEST_USER_ID,
    2
  );

  console.log("\n========== RECENT HISTORY ==========");
  console.log(history);

  // Delete conversation
  const deleted = await deleteConversation(
    conversation.id,
    TEST_USER_ID
  );

  console.log("\nConversation deleted:", deleted);
}

testConversation().catch((error) => {
  console.error("Conversation test failed:", error);
  process.exit(1);
});
