import { isUtf8 } from "node:buffer";

import { z } from "zod";

const MB = 1024 * 1024;
// The largest file of any type.
export const MAX_DOCUMENT_BYTES = 4 * MB;
const MAX_FILE_NAME_LENGTH = 255;

export const DOCUMENT_FILE_TYPES = {
  txt: {
    mimeTypes: ["text/plain"],
    storedContentType: "text/plain; charset=utf-8",
    maxBytes: MB,
  },
  md: {
    // Many clients do not know Markdown and send it as plain text.
    mimeTypes: ["text/markdown", "text/x-markdown", "text/plain"],
    storedContentType: "text/markdown; charset=utf-8",
    maxBytes: MB,
  },
  // The F0 tier of Document Intelligence accepts at most 4 MB.
  pdf: {
    mimeTypes: ["application/pdf"],
    storedContentType: "application/pdf",
    maxBytes: 4 * MB,
    signature: "%PDF-",
  },
  docx: {
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    storedContentType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    maxBytes: 4 * MB,
    // A DOCX file is a zip archive.
    signature: "PK\u0003\u0004",
  },
} as const;

export type DocumentExtension = keyof typeof DOCUMENT_FILE_TYPES;

export function fileExtension(fileName: string): DocumentExtension | undefined {
  const extension = /\.([^.]+)$/.exec(fileName)?.[1]?.toLowerCase();

  return extension && Object.hasOwn(DOCUMENT_FILE_TYPES, extension)
    ? (extension as DocumentExtension)
    : undefined;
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
      .refine(fileExtension, "Only .txt, .md, .pdf and .docx files are supported."),

    // Without parameters such as `; charset=utf-8`.
    contentType: z
      .string()
      .transform((value) => value.split(";")[0]!.trim().toLowerCase()),

    content: z
      .instanceof(Buffer, { message: "File content is required." })
      .refine((content) => content.length > 0, "The file is empty."),
  })
  .superRefine(({ originalFileName, contentType, content }, context) => {
    const extension = fileExtension(originalFileName);

    if (!extension) return;

    const type = DOCUMENT_FILE_TYPES[extension];
    const refuse = (path: string, message: string) =>
      context.addIssue({ code: "custom", path: [path], message });

    if (content.length > type.maxBytes) {
      refuse("content", `The file is larger than ${type.maxBytes / MB} MB.`);
    }

    if ("signature" in type) {
      if (!content.subarray(0, type.signature.length).equals(Buffer.from(type.signature))) {
        refuse("content", `The file is not a .${extension} file.`);
      }
    } else if (!isUtf8(content) || content.includes(0)) {
      refuse("content", "The file is not UTF-8 text.");
    }

    if (!(type.mimeTypes as readonly string[]).includes(contentType)) {
      refuse(
        "contentType",
        `The content type does not match a .${extension} file.`,
      );
    }
  });
