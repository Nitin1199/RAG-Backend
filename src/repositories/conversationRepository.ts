import { randomUUID } from "crypto";

import { conversationsContainer } from "../config/cosmos";
import type { Conversation } from "../interfaces/conversation";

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

export async function update(
  conversation: Conversation,
): Promise<Conversation> {
  conversation.updatedAt = new Date().toISOString();

  const { resource } = await conversationsContainer
    .item(conversation.id, conversation.userId)
    .replace(conversation);

  if (!resource) {
    throw new Error("Failed to update conversation.");
  }

  return resource as Conversation;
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