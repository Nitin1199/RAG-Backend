import { createHash, createHmac } from "node:crypto";

import { config } from "../config/env";

// One logical chat submission, identified by the client's idempotency key.
// Its two messages get IDs derived from the key, so Cosmos, which keeps IDs
// unique within a conversation, cannot store either of them twice.
export interface Submission {
  userMessageId: string;
  assistantMessageId: string;
  // Tells a retry from a key reused for another question. An HMAC with a server
  // secret, so that stored records cannot be used to guess the text that
  // redaction removed.
  requestHash: string;
}

// The frontend derives the same user message ID (lib/submission.ts).
export function submissionFor(key: string, question: string): Submission {
  const userMessageId = `q-${createHash("sha256").update(key).digest("hex")}`;

  return {
    userMessageId,
    assistantMessageId: `${userMessageId}-reply`,
    // The separator keeps the key and the question from running together.
    requestHash: createHmac("sha256", config.idempotencyHmacSecret)
      .update(key)
      .update("\0")
      .update(question)
      .digest("hex"),
  };
}
