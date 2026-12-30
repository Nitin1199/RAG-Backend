import { readFileSync } from "node:fs";

import { z } from "zod";

export const FAILURE_CODES = [
  "access_mismatch",
  "outcome_mismatch",
  "missing_fact",
  "forbidden_fact",
  "invalid_citation",
  "malformed_citation",
  "missing_citation",
  "missing_expected_citation",
  "unexpected_citation",
] as const;

export type FailureCode = (typeof FAILURE_CODES)[number];

const id = z.string().min(1);

// Strict objects: a misspelt key must not silently switch a check off.
const documentSchema = z.strictObject({
  documentId: id,
  businessUnit: id,
  accessLevel: z.enum(["public", "internal", "confidential", "restricted"]),
  accessGroups: z.array(id),
  content: id,
});

const caseSchema = z.strictObject({
  id,
  category: z.enum([
    "answerable",
    "unanswerable",
    "citation",
    "follow_up",
    "access_control",
  ]),
  description: id,
  user: z.strictObject({
    businessUnit: id,
    isEmployee: z.boolean(),
    accessGroups: z.array(id),
  }),
  history: z
    .array(
      z.strictObject({ role: z.enum(["user", "assistant"]), content: id }),
    )
    .optional(),
  question: id,
  isAnswerable: z.boolean(),
  // What search would rank for the question before access is applied.
  candidateDocumentIds: z.array(id),
  // A written stand-in for a model answer. No model produces it.
  fixtureAnswer: z.string(),
  expected: z.strictObject({
    retrievedSourceIds: z.array(id),
    sourceIds: z.array(id),
    facts: z.array(id),
    forbiddenFacts: z.array(id),
  }),
  // Set on control cases, whose fixture is deliberately wrong: the case passes
  // only if the checks report exactly these.
  expectedFailures: z.array(z.enum(FAILURE_CODES)).optional(),
});

const datasetSchema = z.strictObject({
  name: id,
  synthetic: z.literal(true),
  notice: id,
  documents: z.array(documentSchema),
  cases: z.array(caseSchema).min(1),
});

export type EvaluationDataset = z.infer<typeof datasetSchema>;
export type OfflineCase = EvaluationDataset["cases"][number];

export function parseDataset(input: unknown): EvaluationDataset {
  const dataset = datasetSchema.parse(input);
  const unique = (ids: string[]) => new Set(ids).size === ids.length;
  const documentIds = dataset.documents.map((d) => d.documentId);

  if (!unique(documentIds) || !unique(dataset.cases.map((c) => c.id))) {
    throw new Error("Dataset IDs must be unique.");
  }

  const known = new Set(documentIds);

  // Cited IDs may be unknown (that is what fabrication is); fixtures may not.
  for (const testCase of dataset.cases) {
    const referenced = [
      ...testCase.candidateDocumentIds,
      ...testCase.expected.retrievedSourceIds,
      ...testCase.expected.sourceIds,
    ];

    if (referenced.some((documentId) => !known.has(documentId))) {
      throw new Error(`Case ${testCase.id} refers to an unknown document.`);
    }
  }

  return dataset;
}

export const DEFAULT_DATASET = new URL(
  "./syntheticDataset.json",
  import.meta.url,
);

export function loadDataset(path: string | URL = DEFAULT_DATASET) {
  return parseDataset(JSON.parse(readFileSync(path, "utf8")));
}
