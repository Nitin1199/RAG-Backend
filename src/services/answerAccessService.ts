import { canAccessDocuments } from "./vectorSearchService";
import { findAnswerSources } from "../repositories/messageRepository";

import type { ConversationMessage } from "../interfaces/message";
import type { UserContext } from "../interfaces/userContext";

// An answer can repeat anything it was generated from, so it depends on its own
// sources and on those of the history the model was given. New answers record
// all of these in `provenance`. Older ones do not: each depends on its own
// sources and on those of every earlier answer, and if any of those stored
// none, its dependencies cannot be established.

// Returned in place of an answer the user may no longer read.
export const WITHHELD_ANSWER =
  "This answer is unavailable because it may rely on documents you can no longer access.";

// The documents an answer cites. Provenance that is stored but cannot be read is
// reported as "", which is never accessible.
function citedDocumentIds(sources: unknown): string[] {
  if (sources === undefined) return [];
  if (!Array.isArray(sources)) return [""];

  return sources.map((source) =>
    typeof source?.documentId === "string" ? source.documentId : "",
  );
}

// What one stored answer says it depends on, or null if that cannot be told.
// Without provenance, only cited documents say anything.
function recordedDependencies({
  provenance,
  sources,
}: ConversationMessage): string[] | null {
  const cited = citedDocumentIds(sources);

  if (provenance === undefined) return cited.length > 0 ? cited : null;

  const type = provenance?.type;
  const ids: unknown = provenance?.documentIds;

  if (type !== "document_backed" && type !== "conversation_only") return null;
  if (!Array.isArray(ids)) return null;
  if (ids.some((id) => typeof id !== "string" || !id)) return null;
  if (type === "document_backed" && ids.length === 0) return null;

  return [...ids, ...cited];
}

// Every document the answer depends on, or null if that cannot be established.
// `answers` are all those of its conversation.
function dependenciesOf(
  answer: ConversationMessage,
  answers: ConversationMessage[],
): string[] | null {
  if (answer.provenance !== undefined) return recordedDependencies(answer);

  const documentIds: string[] = [];

  for (const earlier of answers) {
    if (earlier.createdAt > answer.createdAt) continue;

    const recorded = recordedDependencies(earlier);
    if (recorded === null) return null;
    documentIds.push(...recorded);
  }

  return documentIds;
}

/**
 * The answers the user may read now, by message ID, each with the documents it
 * depends on. Any other answer must be withheld. The caller must have checked
 * that the conversation belongs to the user. Lookup errors are thrown.
 */
export async function findReadableAnswers(
  conversationId: string,
  userContext: UserContext,
  including: ConversationMessage[] = [],
): Promise<Map<string, string[]>> {
  const answers = [
    ...new Map(
      [...(await findAnswerSources(conversationId)), ...including]
        .filter(({ role }) => role === "assistant")
        .map((answer) => [answer.id, answer]),
    ).values(),
  ];

  const dependencies = answers.map((answer) => ({
    id: answer.id,
    documentIds: dependenciesOf(answer, answers),
  }));

  const documentIds = [
    ...new Set(dependencies.flatMap(({ documentIds }) => documentIds ?? [])),
  ];

  const allowed = await Promise.all(
    documentIds.map((id) => canAccessDocuments([id], userContext)),
  );

  const refused = new Set(documentIds.filter((_, i) => !allowed[i]));
  const readable = new Map<string, string[]>();

  for (const { id, documentIds } of dependencies) {
    if (documentIds?.every((documentId) => !refused.has(documentId))) {
      readable.set(id, [...new Set(documentIds)]);
    }
  }

  return readable;
}

// Drops the answers the user may not read. Order and roles are kept. Also gives
// the documents that an answer generated from this history depends on.
export async function filterReadableHistory(
  history: ConversationMessage[],
  conversationId: string,
  userContext: UserContext,
): Promise<{ history: ConversationMessage[]; documentIds: string[] }> {
  if (!history.some(({ role }) => role === "assistant")) {
    return { history, documentIds: [] };
  }

  const readable = await findReadableAnswers(
    conversationId,
    userContext,
    history,
  );

  const kept = history.filter(
    ({ role, id }) => role !== "assistant" || readable.has(id),
  );

  return {
    history: kept,
    documentIds: [...new Set(kept.flatMap(({ id }) => readable.get(id) ?? []))],
  };
}

// The conversation as it may be shown to the user: every message stays in place,
// and an answer they may not read keeps neither its text nor its sources.
export async function withholdUnreadableAnswers(
  messages: ConversationMessage[],
  conversationId: string,
  userContext: UserContext,
): Promise<ConversationMessage[]> {
  if (!messages.some(({ role }) => role === "assistant")) return messages;

  const readable = await findReadableAnswers(
    conversationId,
    userContext,
    messages,
  );

  return messages.map((message) => {
    if (message.role !== "assistant" || readable.has(message.id)) {
      return message;
    }

    const { sources: _sources, ...kept } = message;

    return { ...kept, content: WITHHELD_ANSWER };
  });
}
