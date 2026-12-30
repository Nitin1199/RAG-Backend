import { searchDocuments } from "./vectorSearchService";
import {
  contextualizeQuestion,
  generateConversationResponse,
  generateLLMResponse,
} from "./llmService";
import {
  filterReadableHistory,
  findReadableAnswers,
} from "./answerAccessService";
import { piiService, PiiServiceError, type PiiCategory } from "./piiService";
import { redactPii } from "./piiRedaction";
import { config } from "../config/env";
import { logger } from "../utils/logger";
import { describeError } from "../utils/safeError";

import {
  createConversation,
  addMessage,
  assertOwnsConversation,
  findMessage,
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

import { submissionFor } from "../utils/submission";
import { AppError } from "../utils/AppError";

import { RAG_SYSTEM_PROMPT } from "../prompts/ragPrompt";

import type { UserContext } from "../interfaces/userContext";
import type {
  ConversationMessage,
  MessageProvenance,
} from "../interfaces/message";

// --------------------------------------------------
// PII detection and redaction
// --------------------------------------------------

// Informational only: returns nothing, so it cannot change the question, and
// never throws, so a failed detection does not stop the chat (fail open).
async function detectQuestionPii(
  question: string,
  requestId?: string,
): Promise<void> {
  const requestLogger = logger.child({ requestId });

  try {
    const { entities } = await piiService.processText(question, requestId);

    if (entities.length === 0) return;

    // Counts only. Never the matched text or its position.
    const categoryCounts: Partial<Record<PiiCategory, number>> = {};

    for (const { category } of entities) {
      categoryCounts[category] = (categoryCounts[category] ?? 0) + 1;
    }

    requestLogger.info(
      { entityCount: entities.length, categoryCounts },
      "[RAG] PII detected in question",
    );
  } catch (error) {
    // The service has already logged the details of its own errors.
    requestLogger.warn(
      {
        provider: "azure-ai-language",
        ...(error instanceof PiiServiceError
          ? { kind: error.kind }
          : { kind: "unexpected", err: describeError(error) }),
      },
      "[RAG] PII detection failed; continuing with the original question",
    );
  }
}

// Shared by every Azure call that redacts one request.
const REDACTION_DEADLINE_MS = 30_000;

// For one request: identical texts are sent to Azure once. Throws if a text
// cannot be redacted (fail closed).
function createRedactor(requestId?: string) {
  const redacted = new Map<string, string>();
  const deadline = AbortSignal.timeout(REDACTION_DEADLINE_MS);

  return async (text: string): Promise<string> => {
    let result = redacted.get(text);

    if (result === undefined) {
      const { entities } = await piiService.processText(
        text,
        requestId,
        deadline,
      );
      result = redactPii(text, entities);
      redacted.set(text, result);
    }

    return result;
  };
}

// Copies for the prompts; the stored messages are not changed. One at a time,
// so that the first failure stops the request and Azure is not flooded.
async function redactHistory(
  history: ConversationMessage[],
  redact: (text: string) => Promise<string>,
): Promise<ConversationMessage[]> {
  const redacted: ConversationMessage[] = [];

  for (const message of history) {
    redacted.push({ ...message, content: await redact(message.content) });
  }

  return redacted;
}

// --------------------------------------------------
// RAG service
// --------------------------------------------------

export async function askQuestion(
  originalQuestion: string,
  userContext: UserContext,
  conversationId?: string,
  requestId?: string,
  idempotencyKey?: string,
) {
  const requestLogger = logger.child({ requestId });

  if (!originalQuestion.trim()) {
    throw new Error("Question cannot be empty.");
  }

  if (!userContext) {
    throw new Error("User context is required.");
  }

  // What an earlier attempt with the same key has already stored.
  const submission = idempotencyKey
    ? submissionFor(idempotencyKey, originalQuestion)
    : undefined;
  let earlierQuestion: ConversationMessage | null = null;

  const assertSameQuestion = (stored: ConversationMessage) => {
    if (submission && stored.requestHash !== submission.requestHash) {
      throw new AppError(
        "This idempotency key was already used for a different question.",
        409,
        true,
        "IDEMPOTENCY_KEY_REUSED",
      );
    }
  };

  // A stored answer can rest on documents it does not cite, so it is returned
  // only while the user may still read everything it depends on.
  const assertMayRead = async (stored: ConversationMessage) => {
    const readable = await findReadableAnswers(
      stored.conversationId,
      userContext,
      [stored],
    );

    if (!readable.has(stored.id)) {
      throw new AppError(
        "You no longer have access to the documents behind this answer.",
        403,
        true,
        "ANSWER_ACCESS_REVOKED",
      );
    }
  };

  if (submission) {
    if (!conversationId) {
      throw new AppError("An idempotency key needs a conversation ID.", 400);
    }

    // Checked here too, not only by the caller: messages are read by
    // conversation ID alone.
    await assertOwnsConversation(conversationId, userContext.userId);

    earlierQuestion = await findMessage(
      conversationId,
      submission.userMessageId,
    );

    if (earlierQuestion) {
      assertSameQuestion(earlierQuestion);

      const answered = await findMessage(
        conversationId,
        submission.assistantMessageId,
      );

      // Already complete: nothing is generated or stored again.
      if (answered) {
        await assertMayRead(answered);

        requestLogger.info({ conversationId }, "[RAG] Returning stored answer");

        return {
          conversationId,
          question: earlierQuestion.content,
          userMessageId: earlierQuestion.id,
          assistantMessageId: answered.id,
          answer: answered.content,
          sources: answered.sources ?? [],
          usage: undefined,
          model: undefined,
          durationMs: undefined,
          truncated: answered.truncated ?? false,
        };
      }
    }
  }

  // Before the question is stored or sent anywhere else.
  if (config.pii.mode === "detect") {
    await detectQuestionPii(originalQuestion, requestId);
  }

  const redact =
    config.pii.mode === "redact" ? createRedactor(requestId) : undefined;

  // Everything below uses this. In redact mode the original is not used again.
  // A retry continues with the question as the first attempt stored it.
  const text = earlierQuestion?.content ?? originalQuestion;
  const question = redact ? await redact(text) : text;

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

  // A retry's history is what came before its question.
  const earlierHistory = submission
    ? storedHistory.filter(
        (message) =>
          message.id !== submission.userMessageId &&
          message.id !== submission.assistantMessageId &&
          (!earlierQuestion || message.createdAt < earlierQuestion.createdAt),
      )
    : storedHistory;

  const selectedHistory = selectConversationHistory(earlierHistory);

  // Before any model sees it: query rewriting, and both ways of answering.
  const { history: readableHistory, documentIds: historyDocumentIds } =
    await filterReadableHistory(
      selectedHistory,
      activeConversationId,
      userContext,
    );

  // Stored messages can predate redact mode. Done before the question is saved,
  // so that a failure leaves no unanswered message behind.
  const history = redact
    ? await redactHistory(readableHistory, redact)
    : readableHistory;

  requestLogger.info(
    {
      storedMessages: storedHistory.length,
      selectedMessages: history.length,
      withheldMessages: selectedHistory.length - readableHistory.length,
      estimatedTokens: estimateHistoryTokens(history),
    },
    "[RAG] Conversation history selected",
  );

  // 3. Store the current user question, unless an earlier attempt did.
  const userMessage = await addMessage(
    activeConversationId,
    userContext.userId,
    "user",
    question,
    undefined,
    submission && {
      id: submission.userMessageId,
      requestHash: submission.requestHash,
    },
  );

  // A concurrent request may have stored this key first.
  assertSameQuestion(userMessage);

  // Lets the client show the question as stored, under the stored ID.
  const storedQuestion = {
    question: userMessage.content,
    userMessageId: userMessage.id,
  };

  // An answer depends on what it cites and on what its history rests on.
  const provenanceFor = (
    type: MessageProvenance["type"],
    documentIds: string[],
  ): MessageProvenance => ({ type, documentIds: [...new Set(documentIds)] });

  // Returns the answer that is stored, which is a concurrent request's if that
  // one finished first.
  const saveAnswer = async (
    answer: string,
    provenance: MessageProvenance,
    sources?: ConversationMessage["sources"],
    truncated = false,
  ) => {
    const stored = await addMessage(
      activeConversationId,
      userContext.userId,
      "assistant",
      answer,
      sources,
      {
        ...(submission && { id: submission.assistantMessageId, truncated }),
        provenance,
      },
    );

    // A concurrent request's answer may rest on documents that this request
    // was not given.
    const given = new Set(provenance.documentIds);
    const isOwn =
      stored.content === answer &&
      stored.provenance?.documentIds.every((id) => given.has(id));

    if (submission && !isOwn) await assertMayRead(stored);

    return {
      assistantMessageId: stored.id,
      answer: stored.content,
      sources: stored.sources ?? [],
      truncated: stored.truncated ?? truncated,
    };
  };

  try {
    requestLogger.info("[RAG] Step 1: Retrieving relevant documents...");

    // 4. Contextualize the question using conversation history.
    let searchQuery = question;

    if (history.length > 0) {
      requestLogger.debug("[RAG] Contextualizing user question...");

      searchQuery = await contextualizeQuestion(question, history, requestId);

      // Neither question is logged.
      requestLogger.debug("[RAG] Question contextualized");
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

    // 6. With no relevant documents, answer from the conversation alone. No
    // sources are stored, but the history's documents are still depended on.
    if (searchResults.length === 0) {
      const response = await generateConversationResponse(
        question,
        history,
        requestId,
      );

      return {
        conversationId: activeConversationId,
        ...storedQuestion,
        ...(await saveAnswer(
          response.answer,
          provenanceFor("conversation_only", historyDocumentIds),
          undefined,
          response.truncated ?? false,
        )),
        usage: response.usage,
        model: response.model,
        durationMs: response.durationMs,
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

      return {
        conversationId: activeConversationId,
        ...storedQuestion,
        // A fixed text: it repeats nothing from the history or documents.
        ...(await saveAnswer(answer, provenanceFor("conversation_only", []))),
        usage: undefined,
        model: undefined,
        durationMs: undefined,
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

    // 13. Generate answer using the question (redacted in redact mode)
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
    const saved = await saveAnswer(
      llmResponse.answer,
      provenanceFor("document_backed", [
        ...sources.map((source) => source.documentId),
        ...historyDocumentIds,
      ]),
      sources,
      llmResponse.truncated ?? false,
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
      ...storedQuestion,
      ...saved,
      usage: llmResponse.usage,
      model: llmResponse.model,
      durationMs: llmResponse.durationMs,
    };
  } catch (error) {
    requestLogger.error(
      { err: describeError(error) },
      "[RAG] Question processing failed",
    );

    throw error;
  }
}
