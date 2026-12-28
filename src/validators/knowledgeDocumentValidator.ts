import { z } from "zod";

const catalogId = (name: string) =>
  z
    .string()
    .trim()
    .min(1, `${name} is required.`)
    .max(100, `${name} is too long.`);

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
      accessLevel: z.enum(
        ["public", "internal", "confidential", "restricted"],
        "accessLevel must be 'public', 'internal', 'confidential' or 'restricted'.",
      ),
      accessGroups: accessGroups.default([]),
    })
    .strict(),
  params: z.object({}).strict(),
  query: z.object({}).strict(),
});

export type UploadKnowledgeDocumentBody = z.infer<
  typeof uploadKnowledgeDocumentSchema
>["body"];
