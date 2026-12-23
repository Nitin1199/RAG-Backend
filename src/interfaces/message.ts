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
  createdAt: string;
}