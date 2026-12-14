
import { searchDocuments } from "./vectorSearchService";
import {
  contextualizeQuestion,
  generateLLMResponse,
} from "./llmService";
import { logger } from "../utils/logger";

import {
  createConversation,
  addMessage,
  getRecentMessages,
} from "./conversationService";

import type { UserContext } from "../interfaces/userContext";

// --------------------------------------------------
// RAG service
// --------------------------------------------------

export async function askQuestion(
  question: string,
  userContext: UserContext,
  conversationId?: string,
  requestId?: string,
) {
  const requestLogger = logger.child({ requestId });

  if (!question.trim()) {
    throw new Error("Question cannot be empty.");
  }

  if (!userContext) {
    throw new Error("User context is required.");
  }

  // 1. Resolve the conversation.
  // Reuse the existing conversation or create a new one.
  let activeConversationId = conversationId;

  if (!activeConversationId) {
    const conversation = await createConversation(userContext.userId);
    activeConversationId = conversation.id;
  }

  requestLogger.info(
    { conversationId: activeConversationId },
    "[RAG] Conversation resolved",
  );

  // 2. Retrieve previous conversation history BEFORE
  // adding the current question.
  const history = await getRecentMessages(
    activeConversationId,
    userContext.userId,
  );

  // 3. Store the current user question.
  await addMessage(
    activeConversationId,
    userContext.userId,
    "user",
    question,
  );

  try {
    requestLogger.info(
      "[RAG] Step 1: Retrieving relevant documents...",
    );

    // 4. Contextualize the question using conversation history.
    let searchQuery = question;

    if (history.length > 0) {
      requestLogger.debug(
        "[RAG] Contextualizing user question...",
      );

      searchQuery = await contextualizeQuestion(
        question,
        history,
        requestId,
      );

      requestLogger.debug(
        {
          originalQuestion: question,
          contextualizedQuery: searchQuery,
        },
        "[RAG] Question contextualized",
      );
    }

    // 5. Retrieve only documents authorized for this user.
    const searchResults = await searchDocuments(
      searchQuery,
      userContext,
      5,
      requestId,
    );

    requestLogger.info(
      { chunkCount: searchResults.length },
      "[RAG] Retrieved authorized chunks",
    );

    // 6. Handle cases where no relevant documents are found.
    if (searchResults.length === 0) {
      const answer =
        "I couldn't find relevant information in the knowledge base.";

      await addMessage(
        activeConversationId,
        userContext.userId,
        "assistant",
        answer,
      );

      return {
        conversationId: activeConversationId,
        answer,
        sources: [],
        usage: undefined,
        model: undefined,
      };
    }

    // 7. Build context from retrieved document chunks.
    const documentContext = searchResults
      .map((result) => {
        return `
          <document>
            <source_id>${result.document.documentId}</source_id>
            <title>${result.document.title}</title>
            <content>
              ${result.document.content}
            </content>
          </document>
        `;
      })
      .join("\n");

    // 8. Build conversation history context.
    const conversationContext = history
      .map((message) => {
        return `${message.role.toUpperCase()}: ${message.content}`;
      })
      .join("\n");

    // 9. Combine conversation history and retrieved documents.
    const context = `
      <conversation_history>
        ${conversationContext || "No previous conversation."}
      </conversation_history>

      <retrieved_documents>
        ${documentContext}
      </retrieved_documents>
    `;

    // 10. Generate answer using the original question
    // and authorized retrieved context.
    requestLogger.info(
      "[RAG] Step 2: Generating answer using LLM...",
    );

    const llmResponse = await generateLLMResponse(
      question,
      context,
      requestId,
    );

    const sources = searchResults.map((result) => ({
      documentId: result.document.documentId,
      title: result.document.title,
      content: result.document.content,
      score: result.score,
      rerankScore: result.rerankScore,
    }));

    // 11. Store the generated assistant response with its sources.
    await addMessage(
      activeConversationId,
      userContext.userId,
      "assistant",
      llmResponse.answer,
      sources,
    );

    requestLogger.info(
      { conversationId: activeConversationId },
      "[RAG] Answer generated successfully",
    );

    // 12. Return answer, sources and conversation ID.
    return {
      conversationId: activeConversationId,
      answer: llmResponse.answer,

      sources,
      usage: llmResponse.usage,
      model: llmResponse.model,
    };
  } catch (error) {
    requestLogger.error(
      { err: error },
      "[RAG] Question processing failed",
    );

    throw error;
  }
}
