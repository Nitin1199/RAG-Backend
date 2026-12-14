
import { z } from "zod";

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
  }).strict(),

  params: z.object({}),
  query: z.object({}),
});

export const conversationIdSchema = z.object({
  body: z.object({}),
  params: z.object({
    id: z.uuid("Invalid conversation ID."),
  }),
  query: z.object({}),
});
