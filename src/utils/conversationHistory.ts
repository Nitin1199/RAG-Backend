
import type { ConversationMessage } from "../interfaces/message";

// Maximum context allocated to stored conversation history.
const MAX_HISTORY_TOKENS = 4000;
const MAX_HISTORY_MESSAGES = 10;

// Approximate token count: a practical estimate, not model-specific tokenization.
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function estimateMessageTokens(message: ConversationMessage): number {
  return estimateTokens(message.role) + estimateTokens(message.content) + 4;
}

/**
 * Groups messages into turns.
 *
 * A turn consists of one or more consecutive user messages followed by
 * an assistant response. An unanswered user message is retained as its
 * own incomplete turn. Assistant messages without a preceding user
 * message are ignored.
 */
function groupConversationTurns(
  messages: ConversationMessage[],
): ConversationMessage[][] {
  const turns: ConversationMessage[][] = [];
  let pendingUserMessages: ConversationMessage[] = [];

  for (const message of messages) {
    if (message.role === "user") {
      // Preserve an earlier unanswered user message as an incomplete turn.
      if (pendingUserMessages.length > 0) {
        turns.push(pendingUserMessages);
      }

      pendingUserMessages = [message];
      continue;
    }

    if (message.role === "assistant") {
      if (pendingUserMessages.length > 0) {
        turns.push([...pendingUserMessages, message]);
        pendingUserMessages = [];
      }
    }
  }

  // Preserve the latest unanswered user message.
  if (pendingUserMessages.length > 0) {
    turns.push(pendingUserMessages);
  }

  return turns;
}

/**
 * Selects the newest complete conversation turns within the token and
 * message limits. The returned messages remain in chronological order.
 */
export function selectConversationHistory(
  messages: ConversationMessage[],
  maxTokens = MAX_HISTORY_TOKENS,
  maxMessages = MAX_HISTORY_MESSAGES,
): ConversationMessage[] {
  if (messages.length === 0 || maxTokens <= 0 || maxMessages <= 0) {
    return [];
  }

  const turns = groupConversationTurns(messages);

  const selectedTurns: ConversationMessage[][] = [];
  let totalTokens = 0;
  let totalMessages = 0;

  // Start with the newest turn and work backwards.
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];

    if (!turn) {
      continue;
    }

    const turnTokens = turn.reduce(
      (total, message) => total + estimateMessageTokens(message),
      0,
    );

    // Never include only part of a turn.
    if (
      totalTokens + turnTokens > maxTokens ||
      totalMessages + turn.length > maxMessages
    ) {
      break;
    }

    selectedTurns.push(turn);
    totalTokens += turnTokens;
    totalMessages += turn.length;
  }

  // Restore chronological order.
  selectedTurns.reverse();

  return selectedTurns.flat();
}

export function estimateHistoryTokens(
  messages: ConversationMessage[],
): number {
  return messages.reduce(
    (total, message) => total + estimateMessageTokens(message),
    0,
  );
}
