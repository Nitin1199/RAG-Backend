
import type { ConversationMessage } from "../interfaces/message";

const MAX_INPUT_TOKENS = 8000;
const MAX_DOCUMENT_CONTEXT_TOKENS = 3000;
const PROMPT_OVERHEAD_TOKENS = 250;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function calculateDocumentTokenBudget(
  systemPrompt: string,
  question: string,
  history: ConversationMessage[],
): number {
  const historyText = history
    .map((message) => `${message.role.toUpperCase()}: ${message.content}`)
    .join("\n");

  const fixedTokens =
    estimateTokens(systemPrompt) +
    estimateTokens(question) +
    estimateTokens(historyText) +
    PROMPT_OVERHEAD_TOKENS;

  const remainingTokens = MAX_INPUT_TOKENS - fixedTokens;

  if (remainingTokens <= 0) {
    throw new Error(
      "System prompt and conversation history exceed the configured input token budget.",
    );
  }

  return Math.min(MAX_DOCUMENT_CONTEXT_TOKENS, remainingTokens);
}

export function selectDocumentChunks<T>(
  documents: T[],
  getDocumentText: (document: T) => string,
  maxTokens: number,
): T[] {
  const selected: T[] = [];
  let totalTokens = 0;

  // Search results are already ordered by relevance.
  for (const document of documents) {
    const documentTokens = estimateTokens(getDocumentText(document));

    if (totalTokens + documentTokens > maxTokens) {
      continue;
    }

    selected.push(document);
    totalTokens += documentTokens;
  }

  return selected;
}
