export interface Conversation {
  id: string;
  userId: string;
  // Set once, from the first user question.
  title?: string;
  createdAt: string;
  updatedAt: string;
}

// Lightweight projection used by the list endpoint (no messages, no userId).
export interface ConversationSummary {
  id: string;
  title: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationPage {
  items: ConversationSummary[];
  // Opaque Cosmos DB token; pass it back unchanged to get the next page.
  continuationToken: string | null;
  hasMore: boolean;
}
