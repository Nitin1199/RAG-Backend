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
import type { UserContext } from "../interfaces/userContext";

import * as conversationRepository from "../repositories/conversationRepository";
import * as messageRepository from "../repositories/messageRepository";
import { withholdUnreadableAnswers } from "./answerAccessService";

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
 * Retrieve a conversation and its message history (chronological order), as the
 * user may see it now: answers resting on documents they can no longer read are
 * replaced. Access lookup errors are thrown.
 */
export async function getConversation(
  conversationId: string,
  userContext: UserContext,
): Promise<ConversationWithMessages | null> {
  const conversation = await conversationRepository.findById(
    conversationId,
    userContext.userId,
  );

  if (!conversation) {
    return null;
  }

  const messages = await messageRepository.findRecentByConversation(
    conversationId,
    MAX_RETRIEVED_MESSAGES,
  );

  const visible = await withholdUnreadableAnswers(
    messages,
    conversationId,
    userContext,
  );

  return {
    ...conversation,
    messages: visible.map(
      ({
        requestHash: _requestHash,
        truncated: _truncated,
        provenance: _provenance,
        ...message
      }) => message,
    ),
  };
}

/**
 * Fails with 404 unless the conversation exists and belongs to the user.
 */
export async function assertOwnsConversation(
  conversationId: string,
  userId: string,
): Promise<void> {
  if (!(await conversationRepository.findById(conversationId, userId))) {
    throw new AppError("Conversation not found.", 404);
  }
}

/**
 * Find one message by ID. The caller must have checked that the conversation
 * belongs to the user.
 */
export async function findMessage(
  conversationId: string,
  id: string,
): Promise<ConversationMessage | null> {
  return messageRepository.findById(conversationId, id);
}

/**
 * Add a message to an owned conversation. With `fields.id`, a message already
 * stored under that ID is returned instead of a second one being added.
 */
export async function addMessage(
  conversationId: string,
  userId: string,
  role: MessageRole,
  content: string,
  sources?: MessageSource[],
  fields?: messageRepository.MessageFields,
): Promise<ConversationMessage> {
  const conversation = await conversationRepository.findById(
    conversationId,
    userId,
  );

  if (!conversation) {
    throw new AppError("Conversation not found.", 404);
  }

  let message: ConversationMessage;

  try {
    message = await messageRepository.create(
      conversationId,
      userId,
      role,
      content,
      sources,
      fields,
    );
  } catch (error: any) {
    const existing =
      error?.code === 409 && fields?.id
        ? await messageRepository.findById(conversationId, fields.id)
        : null;

    if (!existing) {
      throw error;
    }

    // Activity was recorded when it was first saved, unless that step failed,
    // which shows as a first question that left no title.
    if (role !== "user" || conversation.title) {
      return existing;
    }

    message = existing;
  }

  // Title: derived once from the first user question, never overwritten.
  // The repository enforces "only if not set" atomically on the server.
  const title =
    role === "user" && !conversation.title
      ? generateConversationTitle(message.content)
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