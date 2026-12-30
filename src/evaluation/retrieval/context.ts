// Which retrieved chunks the application would put in the prompt: the same
// history selection, budget and chunk selection as ragService.askQuestion.
import { RAG_SYSTEM_PROMPT } from "../../prompts/ragPrompt";
import type { ConversationMessage } from "../../interfaces/message";
import {
  calculateDocumentTokenBudget,
  selectDocumentChunks,
} from "../../utils/contextBudget";
import { selectConversationHistory } from "../../utils/conversationHistory";

interface Chunk {
  document: { documentId: string; title: string; content: string };
}

// A copy of the text ragService measures; its whitespace counts towards the
// budget. retrievalEvaluation.test.ts fails if the two differ.
export const budgetText = (result: Chunk) => `
        <document>
          <source_id>${result.document.documentId}</source_id>
          <title>${result.document.title}</title>
          <content>${result.document.content}</content>
        </document>
      `;

export function selectContext<T extends Chunk>(
  question: string,
  history: { role: "user" | "assistant"; content: string }[],
  results: T[],
): T[] {
  // Only role and content are used by the two functions below.
  const selected = selectConversationHistory(history as ConversationMessage[]);
  const budget = calculateDocumentTokenBudget(
    RAG_SYSTEM_PROMPT,
    question,
    selected,
  );

  return selectDocumentChunks(results, budgetText, budget);
}
