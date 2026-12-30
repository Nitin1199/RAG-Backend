// Loads the synthetic retrieval corpus and cuts it with the real chunker.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { z } from "zod";

import { chunkDocument, type DocumentChunk } from "../../services/chunkingService";

const id = z.string().min(1);

const userSchema = z.strictObject({
  businessUnit: id,
  isEmployee: z.boolean(),
  accessGroups: z.array(id),
});

const blockSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("heading"), content: id, level: z.number().int().min(1) }),
  z.strictObject({ type: z.literal("paragraph"), content: id }),
  z.strictObject({ type: z.literal("table"), content: id, headerRowCount: z.number().int().min(0) }),
]);

// How an old or unapproved document says that it is one. Only what is written
// in the text or title can reach search: the index has no status field.
const MARKINGS = ["none", "title", "first_section", "every_section", "dates_only"] as const;

const evidenceSchema = z.strictObject({ documentId: id, quote: id });

const documentSchema = z.strictObject({
  // The prefix marks what may be in an evaluation index.
  documentId: z.string().regex(/^syn-[a-z0-9-]+$/),
  title: id,
  category: id,
  businessUnit: id,
  accessLevel: z.enum(["public", "internal", "confidential", "restricted"]),
  accessGroups: z.array(id),
  // Exactly one of the two. Blocks are chunked as an extracted PDF or DOCX is.
  paragraphs: z.array(id).min(1).optional(),
  blocks: z.array(blockSchema).min(1).optional(),
  // Evaluation labels only; never indexed.
  family: id.optional(),
  status: z.enum(["current", "superseded", "archived", "draft"]).optional(),
  marking: z.enum(MARKINGS).optional(),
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
    "version",
    "near_duplicate",
    "multi_section",
    "table",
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
  // Give either this (one quote per requirement) or `requirements`.
  expectedEvidence: z.array(evidenceSchema).optional(),
  // All must be met; any one quote of a requirement meets it.
  requirements: z
    .array(z.strictObject({ id, anyOf: z.array(evidenceSchema).min(1) }))
    .optional(),
  // For this question only. The same text may be evidence for another one.
  // Answers it from a version that is not current.
  outdated: z.array(evidenceSchema).optional(),
  // Looks like an answer but applies to something else.
  distractor: z.array(evidenceSchema).optional(),
  // The expected result rests on an access rule nobody has confirmed.
  pendingConfirmation: z.enum(["non_employee_group_access"]).optional(),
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
export type Requirement = NonNullable<RetrievalCase["requirements"]>[number];
export type Marking = (typeof MARKINGS)[number];

export function requirementsOf(testCase: RetrievalCase): Requirement[] {
  return (
    testCase.requirements ??
    (testCase.expectedEvidence ?? []).map((item, index) => ({
      id: `r${index + 1}`,
      anyOf: [item],
    }))
  );
}

// What an unranked listing returns in one page.
export const MAX_CORPUS_CHUNKS = 1000;

function chunkCorpusDocument(document: CorpusDocument): DocumentChunk[] {
  if ((document.paragraphs === undefined) === (document.blocks === undefined)) {
    throw new Error(
      `${document.documentId}: give either paragraphs or blocks.`,
    );
  }

  const source = { extractor: "text" as const };
  const content = document.paragraphs
    ? document.paragraphs.join("\n\n")
    : {
        fileName: document.documentId,
        pageCount: 0,
        blocks: document.blocks!.map((block, tableIndex) =>
          block.type === "table"
            ? { ...block, source, cells: [], rowCount: 0, columnCount: 0, tableIndex }
            : { ...block, source },
        ),
      };

  return chunkDocument(
    content,
    document.documentId,
    document.title,
    document.businessUnit,
    document.accessLevel,
    document.accessGroups,
  );
}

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

  const chunks = corpus.documents.flatMap(chunkCorpusDocument);

  if (chunks.length > MAX_CORPUS_CHUNKS) {
    throw new Error(`The corpus has more than ${MAX_CORPUS_CHUNKS} chunks.`);
  }

  for (const testCase of corpus.cases) {
    validateCase(testCase, corpus.documents, chunks);
  }

  return { ...corpus, chunks };
}

function validateCase(
  testCase: RetrievalCase,
  documents: CorpusDocument[],
  chunks: DocumentChunk[],
) {
  const fail = (reason: string): never => {
    throw new Error(`Case ${testCase.id}: ${reason}`);
  };
  const followUp = testCase.history !== undefined;

  if (
    followUp !== (testCase.rewrittenQuery !== undefined) ||
    followUp !== (testCase.rewriteSource !== undefined)
  ) {
    fail("history, rewrittenQuery and rewriteSource go together.");
  }

  if (
    (testCase.expectedEvidence === undefined) ===
    (testCase.requirements === undefined)
  ) {
    fail("give either expectedEvidence or requirements.");
  }

  const requirements = requirementsOf(testCase);

  if (new Set(requirements.map((r) => r.id)).size !== requirements.length) {
    fail("requirement IDs must be unique.");
  }

  // Which chunks carry a quote. Refuses one that could never count.
  const chunksWith = ({ documentId, quote }: { documentId: string; quote: string }) => {
    const document = documents.find((d) => d.documentId === documentId);

    if (!document || !mayRead(testCase.user, document)) {
      fail("evidence in an unknown or unreadable document.");
    }

    const found = chunks.filter(
      (chunk) =>
        chunk.documentId === documentId &&
        normalizeText(chunk.content).includes(normalizeText(quote)),
    );

    // Also catches a quote that a chunk boundary cuts in two.
    if (found.length === 0) {
      fail(`no chunk of ${documentId} contains the quote "${quote}".`);
    }

    return found.map((chunk) => chunk.id);
  };

  const supporting = new Set(
    requirements.flatMap((r) => r.anyOf.flatMap(chunksWith)),
  );
  const outdated = new Set((testCase.outdated ?? []).flatMap(chunksWith));
  const distractor = new Set((testCase.distractor ?? []).flatMap(chunksWith));

  for (const { documentId } of testCase.outdated ?? []) {
    const status = documents.find((d) => d.documentId === documentId)!.status;

    if (!status || status === "current") {
      fail(`${documentId} is current, so it cannot be outdated evidence.`);
    }
  }

  // A chunk has one role per question.
  for (const chunkId of [...outdated, ...distractor]) {
    if (supporting.has(chunkId) || (outdated.has(chunkId) && distractor.has(chunkId))) {
      fail(`chunk ${chunkId} is given two roles.`);
    }
  }
}

// "baseline" is the Phase 3 corpus and must not change.
export const CORPORA = {
  baseline: new URL("./corpus.json", import.meta.url),
  hard: new URL("./corpus-hard.json", import.meta.url),
};
export type CorpusName = keyof typeof CORPORA;

export const DEFAULT_CORPUS = CORPORA.baseline;

export const corpusHash = (path: string | URL) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

export function loadCorpus(path: string | URL = DEFAULT_CORPUS): Corpus {
  return parseCorpus(JSON.parse(readFileSync(path, "utf8")));
}
