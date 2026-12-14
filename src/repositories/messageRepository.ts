import { randomUUID } from "crypto";

import { messagesContainer } from "../config/cosmos";
import type {
  ConversationMessage,
  MessageRole,
  MessageSource,
} from "../interfaces/message";

const MAX_HISTORY_MESSAGES = 10;

export async function create(
  conversationId: string,
  userId: string,
  role: MessageRole,
  content: string,
  sources?: MessageSource[],
): Promise<ConversationMessage> {
  const message: ConversationMessage = {
    id: randomUUID(),
    conversationId,
    userId,
    role,
    content,
    ...(sources && { sources }),
    createdAt: new Date().toISOString(),
  };

  const { resource } = await messagesContainer.items.create(
    message,
  );

  if (!resource) {
    throw new Error("Failed to create conversation message.");
  }

  return resource as ConversationMessage;
}

export async function findRecentByConversation(
  conversationId: string,
  limit = MAX_HISTORY_MESSAGES,
): Promise<ConversationMessage[]> {
  const safeLimit = Math.max(1, Math.min(limit, 100));

  const query = {
    query: `
      SELECT TOP @limit *
      FROM c
      WHERE c.conversationId = @conversationId
      ORDER BY c.createdAt DESC
    `,
    parameters: [
      { name: "@limit", value: safeLimit },
      { name: "@conversationId", value: conversationId },
    ],
  };

  const { resources } = await messagesContainer.items
    .query<ConversationMessage>(query, {
      partitionKey: conversationId,
    })
    .fetchAll();

  // Return messages in chronological order for LLM history.
  return resources.reverse();
}

export async function removeByConversation(
  conversationId: string,
): Promise<void> {
  const query = {
    query: "SELECT c.id FROM c WHERE c.conversationId = @conversationId",
    parameters: [
      { name: "@conversationId", value: conversationId },
    ],
  };

  const { resources } = await messagesContainer.items
    .query<{ id: string }>(query, {
      partitionKey: conversationId,
    })
    .fetchAll();

  // Delete each message using its partition key.
  await Promise.all(
    resources.map((message) =>
      messagesContainer
        .item(message.id, conversationId)
        .delete(),
    ),
  );
}