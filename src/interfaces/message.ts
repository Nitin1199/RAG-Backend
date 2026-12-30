export type MessageRole = "user" | "assistant";

export interface MessageSource {
  documentId: string;
  title: string;
  content: string;
  score?: number | undefined;
  rerankScore?: number | undefined;
}

// What an assistant answer depends on. For access checks only; never sent to
// clients.
export interface MessageProvenance {
  // document_backed: documents were retrieved for this answer.
  // conversation_only: none were, though the history may rest on some.
  // unknown: cannot be established, so the answer is always withheld.
  type: "document_backed" | "conversation_only" | "unknown";
  // Every document the answer depends on, including those inherited from the
  // history it was generated from.
  documentIds: string[];
}

export interface ConversationMessage {
  id: string;
  conversationId: string;
  userId: string;
  role: MessageRole;
  content: string;
  // Documents used to generate an assistant answer.
  sources?: MessageSource[];
  // Set on assistant messages. Older ones have none, which means unknown.
  provenance?: MessageProvenance;
  // Set only on messages saved with an idempotency key, and not sent to
  // clients: requestHash on the question, truncated on the answer.
  requestHash?: string;
  truncated?: boolean;
  createdAt: string;
}