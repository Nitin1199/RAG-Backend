// Classifies an answer by its text. Metadata such as the model name cannot do
// this: both answer paths call a model, and a model can write a refusal.
import { NO_KNOWLEDGE_ANSWER } from "../prompts/ragPrompt";

// Asked for by RAG_SYSTEM_PROMPT (answers with documents). The prompt wraps the
// sentence over several lines, so it is repeated here; a test keeps them equal.
export const DOCUMENT_REFUSAL_ANSWER =
  "I couldn't find sufficient information in the available knowledge base to answer this question.";

// The fixed answer of ragService when no chunk fits the token budget. It says
// nothing about what the knowledge base holds, so it is not a refusal.
export const CONTEXT_BUDGET_ANSWER =
  "I couldn't fit the retrieved information within the available context budget.";

export type AnswerClassification =
  | "answer"
  | "refusal"
  // A refusal sentence together with other text.
  | "partial_refusal"
  | "context_budget"
  | "empty";

// Ignores differences a model introduces without changing the sentence.
function normalize(text: string): string {
  return text
    .replace(/\[Source:[^\]]*\]/gi, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D*_]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^["'> ]+|["' ]+$/g, "")
    .replace(/\.+$/, "")
    .toLowerCase();
}

const refusals = [DOCUMENT_REFUSAL_ANSWER, NO_KNOWLEDGE_ANSWER].map(normalize);

export function classifyAnswer(answer: string): AnswerClassification {
  const text = normalize(answer);

  if (!text) return "empty";
  if (refusals.includes(text)) return "refusal";
  if (text === normalize(CONTEXT_BUDGET_ANSWER)) return "context_budget";
  if (refusals.some((refusal) => text.includes(refusal))) {
    return "partial_refusal";
  }

  return "answer";
}
