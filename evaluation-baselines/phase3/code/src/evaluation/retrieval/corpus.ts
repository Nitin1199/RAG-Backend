// Loads the synthetic retrieval corpus and cuts it with the real chunker.
import { readFileSync } from "node:fs";

import { z } from "zod";

import { chunkDocument, type DocumentChunk } from "../../services/chunkingService";

const id = z.string().min(1);

const userSchema = z.strictObject({
  businessUnit: id,
  isEmployee: z.boolean(),
  accessGroups: z.array(id),
});

const documentSchema = z.strictObject({
  // The prefix marks what may be in an evaluation index.
  documentId: z.string().regex(/^syn-[a-z0-9-]+$/),
  title: id,
  category: id,
  businessUnit: id,
  accessLevel: z.enum(["public", "internal", "confidential", "restricted"]),
  accessGroups: z.array(id),
  paragraphs: z.array(id).min(1),
});

const caseSchema = z.strictObject({
  id,
  category: z.enum([
    "direct",
    "paraphrase",
    "multi_chunk",
    "multi_document",
    "hard",
    "unanswerable",
    "access_control",
    "follow_up",
  ]),
  description: id,
  user: userSchema,
  question: id,
  history: z
    .array(
      z.strictObject({ role: z.enum(["user", "assistant"]), content: id }),
    )
    .min(1)
    .optional(),
  // What search is given for a follow-up, recorded so that no model is called.
  rewrittenQuery: id.optional(),
  rewriteSource: z.enum(["hand_written", "captured_from_model"]).optional(),
  // Exact text that a relevant chunk contains. Empty: nothing should answer.
  expectedEvidence: z.array(z.strictObject({ documentId: id, quote: id })),
});

const corpusSchema = z.strictObject({
  name: id,
  version: id,
  synthetic: z.literal(true),
  notice: id,
  documents: z.array(documentSchema).min(1),
  cases: z.array(caseSchema).min(1),
});

export type EvaluationUser = z.infer<typeof userSchema>;
export type CorpusDocument = z.infer<typeof documentSchema>;
export type RetrievalCase = z.infer<typeof caseSchema>;
export type Corpus = z.infer<typeof corpusSchema> & { chunks: DocumentChunk[] };

// The access rules stated on their own, not through the filter, so that a wrong
// filter is noticed.
export function mayRead(
  user: EvaluationUser,
  document: {
    businessUnit: string;
    accessLevel: string;
    accessGroups: string[];
  },
): boolean {
  if (document.businessUnit !== user.businessUnit) return false;
  if (document.accessLevel === "public") return true;
  if (document.accessLevel === "internal") return user.isEmployee;
  return document.accessGroups.some((g) => user.accessGroups.includes(g));
}

export const normalizeText = (text: string) =>
  text.replace(/\s+/g, " ").trim().toLowerCase();

export function parseCorpus(input: unknown): Corpus {
  const corpus = corpusSchema.parse(input);
  const unique = (ids: string[]) => new Set(ids).size === ids.length;

  if (
    !unique(corpus.documents.map((d) => d.documentId)) ||
    !unique(corpus.cases.map((c) => c.id))
  ) {
    throw new Error("Corpus IDs must be unique.");
  }

  const chunks = corpus.documents.flatMap((document) =>
    chunkDocument(
      document.paragraphs.join("\n\n"),
      document.documentId,
      document.title,
      document.businessUnit,
      document.accessLevel,
      document.accessGroups,
    ),
  );

  for (const testCase of corpus.cases) {
    const followUp = testCase.history !== undefined;

    if (
      followUp !== (testCase.rewrittenQuery !== undefined) ||
      followUp !== (testCase.rewriteSource !== undefined)
    ) {
      throw new Error(
        `Case ${testCase.id}: history, rewrittenQuery and rewriteSource go together.`,
      );
    }

    for (const { documentId, quote } of testCase.expectedEvidence) {
      const document = corpus.documents.find(
        (d) => d.documentId === documentId,
      );

      if (!document || !mayRead(testCase.user, document)) {
        throw new Error(
          `Case ${testCase.id}: evidence in an unknown or unreadable document.`,
        );
      }

      // Also catches a quote that a chunk boundary cuts in two.
      if (
        !chunks.some(
          (chunk) =>
            chunk.documentId === documentId &&
            normalizeText(chunk.content).includes(normalizeText(quote)),
        )
      ) {
        throw new Error(
          `Case ${testCase.id}: no chunk of ${documentId} contains the quote.`,
        );
      }
    }
  }

  return { ...corpus, chunks };
}

export const DEFAULT_CORPUS = new URL("./corpus.json", import.meta.url);

export function loadCorpus(path: string | URL = DEFAULT_CORPUS): Corpus {
  return parseCorpus(JSON.parse(readFileSync(path, "utf8")));
}
