import { isUtf8 } from "node:buffer";

import { z } from "zod";

export const MAX_DOCUMENT_BYTES = 1024 * 1024;
const MAX_FILE_NAME_LENGTH = 255;

export const DOCUMENT_FILE_TYPES = {
  txt: {
    mimeTypes: ["text/plain"],
    storedContentType: "text/plain; charset=utf-8",
  },
  md: {
    // Many clients do not know Markdown and send it as plain text.
    mimeTypes: ["text/markdown", "text/x-markdown", "text/plain"],
    storedContentType: "text/markdown; charset=utf-8",
  },
} as const;

export type DocumentExtension = keyof typeof DOCUMENT_FILE_TYPES;

export function fileExtension(fileName: string): DocumentExtension | undefined {
  const extension = /\.([^.]+)$/.exec(fileName)?.[1]?.toLowerCase();

  return extension === "txt" || extension === "md" ? extension : undefined;
}

// The declared MIME type comes from the client, so the extension and the bytes
// are checked as well.
export const documentFileSchema = z
  .object({
    originalFileName: z
      .string()
      .min(1, "File name is required.")
      .max(MAX_FILE_NAME_LENGTH, "File name is too long.")
      .regex(/^[^/\\\p{Cc}]+$/u, "File name contains invalid characters.")
      .refine(fileExtension, "Only .txt and .md files are supported."),

    // Without parameters such as `; charset=utf-8`.
    contentType: z
      .string()
      .transform((value) => value.split(";")[0]!.trim().toLowerCase()),

    content: z
      .instanceof(Buffer, { message: "File content is required." })
      .refine((content) => content.length > 0, "The file is empty.")
      .refine(
        (content) => content.length <= MAX_DOCUMENT_BYTES,
        "The file is larger than 1 MB.",
      )
      .refine(
        (content) => isUtf8(content) && !content.includes(0),
        "The file is not UTF-8 text.",
      ),
  })
  .superRefine(({ originalFileName, contentType }, context) => {
    const extension = fileExtension(originalFileName);
    const allowed: readonly string[] = extension
      ? DOCUMENT_FILE_TYPES[extension].mimeTypes
      : [];

    if (extension && !allowed.includes(contentType)) {
      context.addIssue({
        code: "custom",
        path: ["contentType"],
        message: `The content type does not match a .${extension} file.`,
      });
    }
  });
