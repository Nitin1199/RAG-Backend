import { AppError } from "../utils/AppError";

import type { Conversation } from "../interfaces/conversation";
import type {
  ConversationMessage,
  MessageRole,
  MessageSource,
} from "../interfaces/message";

import * as conversationRepository from "../repositories/conversationRepository";
import * as messageRepository from "../repositories/messageRepository";

const MAX_HISTORY_MESSAGES = 10;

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
 * Retrieve a conversation and its message history.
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
    MAX_HISTORY_MESSAGES,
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

  await conversationRepository.update(conversation);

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