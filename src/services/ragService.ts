import { searchDocuments } from "./vectorSearchService";
import { contextualizeQuestion, generateLLMResponse } from "./llmService";
import { logger } from "../utils/logger";

import {
  createConversation,
  addMessage,
  getRecentMessages,
} from "./conversationService";

import {
  selectConversationHistory,
  estimateHistoryTokens,
} from "../utils/conversationHistory";

import {
  calculateDocumentTokenBudget,
  selectDocumentChunks,
  estimateTokens,
} from "../utils/contextBudget";

import { RAG_SYSTEM_PROMPT } from "../prompts/ragPrompt";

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
  const storedHistory = await getRecentMessages(
    activeConversationId,
    userContext.userId,
    20,
  );

  const history = selectConversationHistory(storedHistory);

  requestLogger.info(
    {
      storedMessages: storedHistory.length,
      selectedMessages: history.length,
      estimatedTokens: estimateHistoryTokens(history),
    },
    "[RAG] Conversation history selected",
  );

  // 3. Store the current user question.
  await addMessage(activeConversationId, userContext.userId, "user", question);

  try {
    requestLogger.info("[RAG] Step 1: Retrieving relevant documents...");

    // 4. Contextualize the question using conversation history.
    let searchQuery = question;

    if (history.length > 0) {
      requestLogger.debug("[RAG] Contextualizing user question...");

      searchQuery = await contextualizeQuestion(question, history, requestId);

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
      8,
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
        durationMs: undefined,
        truncated: false,
      };
    }

    // 7. Build conversation history context.
    const conversationContext = history
      .map((message) => {
        return `${message.role.toUpperCase()}: ${message.content}`;
      })
      .join("\n");

    // 8. Calculate the available document context budget.
    const documentTokenBudget = calculateDocumentTokenBudget(
      RAG_SYSTEM_PROMPT,
      question,
      history,
    );

    // 9. Select document chunks within the token budget.
    const selectedResults = selectDocumentChunks(
      searchResults,
      (result) => `
        <document>
          <source_id>${result.document.documentId}</source_id>
          <title>${result.document.title}</title>
          <content>${result.document.content}</content>
        </document>
      `,
      documentTokenBudget,
    );

    const estimatedDocumentTokens = selectedResults.reduce(
      (total, result) =>
        total +
        estimateTokens(`
          <document>
            <source_id>${result.document.documentId}</source_id>
            <title>${result.document.title}</title>
            <content>${result.document.content}</content>
          </document>
        `),
      0,
    );

    requestLogger.info(
      {
        retrievedChunks: searchResults.length,
        selectedChunks: selectedResults.length,
        documentTokenBudget,
        estimatedDocumentTokens,
      },
      "[RAG] Document context selected",
    );

    // 10. Handle cases where no chunks fit the context budget.
    if (selectedResults.length === 0) {
      const answer =
        "I couldn't fit the retrieved information within the available context budget.";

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
        durationMs: undefined,
        truncated: false,
      };
    }

    // 11. Build document context using selected chunks only.
    const documentContext = selectedResults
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

    // 12. Combine conversation history and retrieved documents.
    const context = `
      <conversation_history>
        ${conversationContext || "No previous conversation."}
      </conversation_history>

      <retrieved_documents>
        ${documentContext}
      </retrieved_documents>
    `;

    // 13. Generate answer using the original question
    // and authorized, budget-selected context.
    requestLogger.info("[RAG] Step 2: Generating answer using LLM...");

    const llmResponse = await generateLLMResponse(question, context, requestId);

    // 14. Return only sources actually included in the LLM context.
    const sources = selectedResults.map((result) => ({
      documentId: result.document.documentId,
      title: result.document.title,
      content: result.document.content,
      score: result.score,
      rerankScore: result.rerankScore,
    }));

    // 15. Store the generated assistant response with its sources.
    await addMessage(
      activeConversationId,
      userContext.userId,
      "assistant",
      llmResponse.answer,
      sources,
    );

    requestLogger.info(
      {
        conversationId: activeConversationId,
        selectedChunks: selectedResults.length,
        model: llmResponse.model,
        usage: llmResponse.usage,
      },
      "[RAG] Answer generated successfully",
    );

    // 16. Return answer, sources and conversation ID.
    return {
      conversationId: activeConversationId,
      answer: llmResponse.answer,
      sources,
      usage: llmResponse.usage,
      model: llmResponse.model,
      durationMs: llmResponse.durationMs,
      truncated: llmResponse.truncated ?? false,
    };
  } catch (error) {
    requestLogger.error({ err: error }, "[RAG] Question processing failed");

    throw error;
  }
}
