import { randomUUID } from "crypto";

import { messagesContainer } from "../config/cosmos";
import type {
  ConversationMessage,
  MessageRole,
  MessageSource,
} from "../interfaces/message";

const MAX_HISTORY_MESSAGES = 10;

export type MessageFields = Partial<
  Pick<ConversationMessage, "id" | "requestHash" | "truncated" | "provenance">
>;

// A point read within the conversation's partition.
export async function findById(
  conversationId: string,
  id: string,
): Promise<ConversationMessage | null> {
  try {
    const { resource } = await messagesContainer
      .item(id, conversationId)
      .read<ConversationMessage>();

    return resource ?? null;
  } catch (error: any) {
    if (error.code === 404) {
      return null;
    }

    throw error;
  }
}

export async function create(
  conversationId: string,
  userId: string,
  role: MessageRole,
  content: string,
  sources?: MessageSource[],
  fields?: MessageFields,
): Promise<ConversationMessage> {
  const message: ConversationMessage = {
    ...fields,
    id: fields?.id ?? randomUUID(),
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

// What every answer in the conversation depends on, however old the answer is.
export async function findAnswerSources(
  conversationId: string,
): Promise<ConversationMessage[]> {
  const query = {
    query: `
      SELECT c.id, c.role, c.sources, c.provenance, c.createdAt
      FROM c
      WHERE c.conversationId = @conversationId AND c.role = 'assistant'
    `,
    parameters: [{ name: "@conversationId", value: conversationId }],
  };

  const { resources } = await messagesContainer.items
    .query<ConversationMessage>(query, {
      partitionKey: conversationId,
    })
    .fetchAll();

  return resources;
}

// Deleting in bounded batches avoids firing thousands of requests at once
// (which would trigger 429 throttling) for very long conversations.
const DELETE_BATCH_SIZE = 20;

/**
 * Delete every message of a conversation. Idempotent: messages that are already
 * gone (404) are ignored, so a retry after a partial failure just finishes the job.
 */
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

  for (let i = 0; i < resources.length; i += DELETE_BATCH_SIZE) {
    const batch = resources.slice(i, i + DELETE_BATCH_SIZE);

    // Delete each message using its partition key.
    await Promise.all(
      batch.map(async (message) => {
        try {
          await messagesContainer
            .item(message.id, conversationId)
            .delete();
        } catch (error: any) {
          if (error?.code !== 404) {
            throw error;
          }
        }
      }),
    );
  }
}
