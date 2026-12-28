import { z } from "zod";

import {
  DEFAULT_DOCUMENT_PAGE_SIZE,
  MAX_CONTINUATION_TOKEN_LENGTH,
  MAX_DOCUMENT_PAGE_SIZE,
} from "../config/pagination";

const catalogId = (name: string) =>
  z
    .string()
    .trim()
    .min(1, `${name} is required.`)
    .max(100, `${name} is too long.`);

const accessLevel = z.enum(
  ["public", "internal", "confidential", "restricted"],
  "accessLevel must be 'public', 'internal', 'confidential' or 'restricted'.",
);

// A multipart field holds text, so the array arrives as JSON.
const accessGroups = z
  .string()
  .transform((value, context): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      context.addIssue({
        code: "custom",
        message: "accessGroups must be a JSON array.",
      });

      return z.NEVER;
    }
  })
  .pipe(
    z
      .array(catalogId("Access group"), "accessGroups must be a JSON array.")
      .max(50, "Too many access groups.")
      .transform((groups) => [...new Set(groups)]),
  );

// The text fields of the multipart body. Strict: server-owned values such as
// `uploadedBy`, `documentId` or `status` are rejected. The file is validated by
// `documentFileSchema`, and the catalog values by the service.
export const uploadKnowledgeDocumentSchema = z.object({
  body: z
    .object({
      title: z
        .string("title is required.")
        .trim()
        .min(1, "title is required.")
        .max(200, "title is too long."),
      description: z
        .string()
        .trim()
        .max(1000, "description is too long.")
        .default(""),
      businessUnit: catalogId("businessUnit"),
      accessLevel,
      accessGroups: accessGroups.default([]),
    })
    .strict(),
  params: z.object({}).strict(),
  query: z.object({}).strict(),
});

export type UploadKnowledgeDocumentBody = z.infer<
  typeof uploadKnowledgeDocumentSchema
>["body"];

export const listKnowledgeDocumentsSchema = z.object({
  body: z.object({}).strict(),
  params: z.object({}).strict(),
  query: z
    .object({
      businessUnit: catalogId("businessUnit").exactOptional(),
      accessLevel: accessLevel.exactOptional(),
      status: z
        .enum(
          ["PENDING", "PROCESSING", "INDEXED", "FAILED", "DELETING", "DELETED"],
          "status must be 'PENDING', 'PROCESSING', 'INDEXED', 'FAILED', 'DELETING' or 'DELETED'.",
        )
        .exactOptional(),
      // Part of a title or file name. Blank means no search.
      search: z.string().trim().max(200, "search is too long.").exactOptional(),

      // Non-numeric or < 1 -> 400. Above the maximum -> clamped to the maximum.
      limit: z.coerce
        .number("limit must be a number.")
        .int("limit must be an integer.")
        .min(1, "limit must be at least 1.")
        .transform((n) => Math.min(n, MAX_DOCUMENT_PAGE_SIZE))
        .default(DEFAULT_DOCUMENT_PAGE_SIZE),

      // Token returned by the previous page, for the same filters.
      continuationToken: z
        .string()
        .min(1, "continuationToken cannot be empty.")
        .max(MAX_CONTINUATION_TOKEN_LENGTH, "continuationToken is too long.")
        .exactOptional(),
    })
    .strict(),
});

export type ListKnowledgeDocumentsQuery = z.infer<
  typeof listKnowledgeDocumentsSchema
>["query"];

// For the routes that act on one document. None takes a body field: a new
// version sends only its file.
export const knowledgeDocumentIdSchema = z.object({
  body: z.object({}).strict(),
  params: z.object({ documentId: z.uuid("Invalid document ID.") }).strict(),
  query: z.object({}).strict(),
});
