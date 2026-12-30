import { canAccessDocuments } from "./vectorSearchService";
import { findAnswerSources } from "../repositories/messageRepository";

import type { ConversationMessage } from "../interfaces/message";
import type { UserContext } from "../interfaces/userContext";

// An answer can repeat anything said before it, so it depends on its own sources
// and on those of every earlier answer in the conversation. That is worked out
// from the stored messages: answers generated without retrieval store none.

/**
 * The time of the first answer citing a document the user may not read now, or
 * undefined if every cited document is readable. That answer and all later ones
 * must be withheld. The caller must have checked that the conversation belongs
 * to the user. Lookup errors are thrown.
 */
export async function findRestrictedSince(
  conversationId: string,
  userContext: UserContext,
  including: ConversationMessage[] = [],
): Promise<string | undefined> {
  const citations = [
    ...(await findAnswerSources(conversationId)),
    ...including,
  ].flatMap(({ sources, createdAt }) =>
    (sources ?? []).map(({ documentId }) => ({ documentId, createdAt })),
  );

  const documentIds = [...new Set(citations.map((c) => c.documentId))];

  const readable = await Promise.all(
    documentIds.map((id) => canAccessDocuments([id], userContext)),
  );

  const refused = new Set(documentIds.filter((_, i) => !readable[i]));

  return citations
    .filter(({ documentId }) => refused.has(documentId))
    .map(({ createdAt }) => createdAt)
    .sort()[0];
}

export function isReadable(
  answer: ConversationMessage,
  restrictedSince: string | undefined,
): boolean {
  return restrictedSince === undefined || answer.createdAt < restrictedSince;
}

// Drops the answers the user may no longer read. Order and roles are kept.
export async function filterReadableHistory(
  history: ConversationMessage[],
  conversationId: string,
  userContext: UserContext,
): Promise<ConversationMessage[]> {
  if (!history.some(({ role }) => role === "assistant")) return history;

  const since = await findRestrictedSince(conversationId, userContext);

  return history.filter(
    (message) => message.role !== "assistant" || isReadable(message, since),
  );
}
