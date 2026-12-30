
import { z } from "zod";

import {
  DEFAULT_CONVERSATION_PAGE_SIZE,
  MAX_CONVERSATION_PAGE_SIZE,
  MAX_CONTINUATION_TOKEN_LENGTH,
} from "../config/pagination";

export const chatSchema = z.object({
  body: z.object({
    question: z
      .string()
      .trim()
      .min(1, "Question cannot be empty.")
      .max(2000, "Question cannot exceed 2000 characters."),

    conversationId: z
      .uuid("Invalid conversation ID.")
      .optional(),

    // The same for every retry of one question.
    idempotencyKey: z
      .uuid("Invalid idempotency key.")
      .optional(),
  }).strict().refine(
    (body) => !body.idempotencyKey || body.conversationId,
    {
      path: ["conversationId"],
      message: "A conversation ID is required with an idempotency key.",
    },
  ),

  params: z.object({}).strict(),
  query: z.object({}).strict(),
});

export const conversationIdSchema = z.object({
  body: z.object({}),
  params: z.object({
    id: z.uuid("Invalid conversation ID."),
  }),
  query: z.object({}),
});

export const listConversationsSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  // Strict: unknown keys (e.g. a client-supplied `userId`) are rejected, not ignored.
  query: z.object({
    // Non-numeric or < 1 -> 400. Above the maximum -> clamped to the maximum.
    limit: z.coerce
      .number("limit must be a number.")
      .int("limit must be an integer.")
      .min(1, "limit must be at least 1.")
      .transform((n) => Math.min(n, MAX_CONVERSATION_PAGE_SIZE))
      .default(DEFAULT_CONVERSATION_PAGE_SIZE),

    // Opaque Cosmos DB token returned by the previous page.
    continuationToken: z
      .string()
      .min(1, "continuationToken cannot be empty.")
      .max(MAX_CONTINUATION_TOKEN_LENGTH, "continuationToken is too long.")
      .optional(),
  }).strict(),
});

export type ListConversationsQuery = z.infer<
  typeof listConversationsSchema
>["query"];
