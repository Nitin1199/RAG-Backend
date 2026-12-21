import { randomUUID } from "crypto";

import type { PatchOperation } from "@azure/cosmos";

import { conversationsContainer } from "../config/cosmos";
import type {
  Conversation,
  ConversationPage,
  ConversationSummary,
} from "../interfaces/conversation";
import { AppError } from "../utils/AppError";

export async function create(
  userId: string,
): Promise<Conversation> {
  const now = new Date().toISOString();

  const conversation: Conversation = {
    id: randomUUID(),
    userId,
    createdAt: now,
    updatedAt: now,
  };

  const { resource } = await conversationsContainer.items.create(
    conversation,
  );

  if (!resource) {
    throw new Error("Failed to create conversation.");
  }

  return resource as Conversation;
}

export async function findById(
  conversationId: string,
  userId: string,
): Promise<Conversation | null> {
  try {
    const { resource } = await conversationsContainer
      .item(conversationId, userId)
      .read<Conversation>();

    return resource ?? null;
  } catch (error: any) {
    if (error.code === 404) {
      return null;
    }

    throw error;
  }
}

/**
 * List one page of a user's conversations, most recently updated first.
 *
 * - The query is pinned to the user's logical partition (`partitionKey`), so it
 *   is a single-partition query and can never return another user's data.
 * - Only summary fields are projected; messages live in another container.
 * - Pagination is delegated to Cosmos DB: one `fetchNext()` call returns at most
 *   `limit` items plus an opaque continuation token. No offsets are calculated.
 */
export async function findPageByUser(
  userId: string,
  limit: number,
  continuationToken?: string,
): Promise<ConversationPage> {
  const query = {
    query: `
      SELECT c.id, c.title, c.createdAt, c.updatedAt
      FROM c
      WHERE c.userId = @userId
      ORDER BY c.updatedAt DESC
    `,
    parameters: [{ name: "@userId", value: userId }],
  };

  const iterator = conversationsContainer.items.query<{
    id: string;
    title?: string;
    createdAt: string;
    updatedAt: string;
  }>(query, {
    partitionKey: userId,
    maxItemCount: limit,
    ...(continuationToken && { continuationToken }),
  });

  let response;

  try {
    response = await iterator.fetchNext();
  } catch (error: any) {
    // A tampered or stale continuation token is rejected by Cosmos DB as a bad request.
    if (continuationToken && error?.code === 400) {
      throw new AppError("Invalid continuation token.", 400);
    }

    throw error;
  }

  const items: ConversationSummary[] = response.resources.map((c) => ({
    id: c.id,
    title: c.title ?? null,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  }));

  // The token is only meaningful while more results exist.
  const nextToken =
    response.hasMoreResults && response.continuationToken
      ? response.continuationToken
      : null;

  return {
    items,
    continuationToken: nextToken,
    hasMore: nextToken !== null,
  };
}

/**
 * Record that a message was added: bump `updatedAt` and, optionally, set the
 * title. Uses a partial update (patch) instead of replacing the document:
 * one small write, and no read-modify-write window in which a concurrent
 * request could overwrite a title that was just set.
 *
 * The title is written only if the document has none yet (server-side
 * condition), so the first writer wins and an existing title is never replaced.
 *
 * Returns false if the conversation no longer exists.
 */
export async function recordActivity(
  conversationId: string,
  userId: string,
  updatedAt: string,
  title?: string,
): Promise<boolean> {
  const item = conversationsContainer.item(conversationId, userId);

  const touchOperation: PatchOperation = {
    op: "set",
    path: "/updatedAt",
    value: updatedAt,
  };

  try {
    if (title) {
      try {
        await item.patch({
          condition: "FROM c WHERE NOT IS_DEFINED(c.title)",
          operations: [
            touchOperation,
            { op: "add", path: "/title", value: title },
          ],
        });

        return true;
      } catch (error: any) {
        // 412: another request set the title first. Keep it, only touch updatedAt.
        if (error?.code !== 412) {
          throw error;
        }
      }
    }

    await item.patch([touchOperation]);

    return true;
  } catch (error: any) {
    if (error?.code === 404) {
      return false;
    }

    throw error;
  }
}

export async function remove(
  conversationId: string,
  userId: string,
): Promise<boolean> {
  try {
    await conversationsContainer
      .item(conversationId, userId)
      .delete();

    return true;
  } catch (error: any) {
    if (error.code === 404) {
      return false;
    }

    throw error;
  }
}