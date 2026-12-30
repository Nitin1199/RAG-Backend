export type MessageRole = "user" | "assistant";

export interface MessageSource {
  documentId: string;
  title: string;
  content: string;
  score?: number | undefined;
  rerankScore?: number | undefined;
}

export interface ConversationMessage {
  id: string;
  conversationId: string;
  userId: string;
  role: MessageRole;
  content: string;
  // Documents used to generate an assistant answer.
  sources?: MessageSource[];
  // Set only on messages saved with an idempotency key, and not sent to
  // clients: requestHash on the question, truncated on the answer.
  requestHash?: string;
  truncated?: boolean;
  createdAt: string;
}