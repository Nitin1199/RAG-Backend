import { AppError } from "../utils/AppError";

import { generateConversationTitle } from "../utils/conversationTitle";

import type {
  Conversation,
  ConversationPage,
} from "../interfaces/conversation";
import type {
  ConversationMessage,
  MessageRole,
  MessageSource,
} from "../interfaces/message";

import * as conversationRepository from "../repositories/conversationRepository";
import * as messageRepository from "../repositories/messageRepository";

// History sent to the LLM as context.
const MAX_HISTORY_MESSAGES = 10;

// Messages returned when a client opens a conversation (GET /api/conversations/:id).
// Matches the hard cap enforced by messageRepository.findRecentByConversation.
const MAX_RETRIEVED_MESSAGES = 100;

export type { MessageRole, ConversationMessage, MessageSource };

export type ConversationWithMessages = Conversation & {
  messages: ConversationMessage[];
};

/**
 * Create a new conversation for an authenticated user.
 */
export async function createConversation(
  userId: string,
): Promise<Conversation> {
  return conversationRepository.create(userId);
}

/**
 * List a page of the user's conversations (newest activity first).
 * Does not load messages. Pagination is handled by Cosmos DB continuation tokens.
 */
export async function listConversations(
  userId: string,
  limit: number,
  continuationToken?: string,
): Promise<ConversationPage> {
  return conversationRepository.findPageByUser(
    userId,
    limit,
    continuationToken,
  );
}

/**
 * Retrieve a conversation and its message history (chronological order).
 */
export async function getConversation(
  conversationId: string,
  userId: string,
): Promise<ConversationWithMessages | null> {
  const conversation = await conversationRepository.findById(
    conversationId,
    userId,
  );

  if (!conversation) {
    return null;
  }

  const messages = await messageRepository.findRecentByConversation(
    conversationId,
    MAX_RETRIEVED_MESSAGES,
  );

  return {
    ...conversation,
    messages,
  };
}

/**
 * Add a message to an owned conversation.
 */
export async function addMessage(
  conversationId: string,
  userId: string,
  role: MessageRole,
  content: string,
  sources?: MessageSource[],
): Promise<ConversationMessage> {
  const conversation = await conversationRepository.findById(
    conversationId,
    userId,
  );

  if (!conversation) {
    throw new AppError("Conversation not found.", 404);
  }

  const message = await messageRepository.create(
    conversationId,
    userId,
    role,
    content,
    sources,
  );

  // Title: derived once from the first user question, never overwritten.
  // The repository enforces "only if not set" atomically on the server.
  const title =
    role === "user" && !conversation.title
      ? generateConversationTitle(content)
      : null;

  // One partial update bumps updatedAt (and sets the title when needed).
  const updated = await conversationRepository.recordActivity(
    conversationId,
    userId,
    message.createdAt,
    title ?? undefined,
  );

  if (!updated) {
    // The conversation was deleted while this message was being saved.
    throw new AppError("Conversation not found.", 404);
  }

  return message;
}

/**
 * Retrieve recent messages for an owned conversation.
 */
export async function getRecentMessages(
  conversationId: string,
  userId: string,
  limit = MAX_HISTORY_MESSAGES,
): Promise<ConversationMessage[]> {
  const conversation = await conversationRepository.findById(
    conversationId,
    userId,
  );

  if (!conversation) {
    throw new AppError("Conversation not found.", 404);
  }

  return messageRepository.findRecentByConversation(
    conversationId,
    limit,
  );
}

/**
 * Delete an owned conversation and its messages.
 *
 * Messages and conversations live in different containers, so there is no
 * cross-container transaction. Messages are deleted first and the conversation
 * last: if anything fails midway the conversation still exists, stays visible
 * to its owner, and the same DELETE can simply be retried (it is idempotent).
 * The reverse order could leave unreachable orphan messages.
 */
export async function deleteConversation(
  conversationId: string,
  userId: string,
): Promise<boolean> {
  const conversation = await conversationRepository.findById(
    conversationId,
    userId,
  );

  if (!conversation) {
    return false;
  }

  await messageRepository.removeByConversation(conversationId);

  return conversationRepository.remove(conversationId, userId);
}