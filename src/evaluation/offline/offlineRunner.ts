// Runs the dataset in memory. It uses the real access filter, refusal
// classifier and citation validator, with a fake search and written answers.
// Nothing here may import configuration or a service client.
import { randomUUID } from "node:crypto";

import { buildAuthorizationFilter } from "../../utils/authorizationFilter";
import {
  validateCitations,
  type CitationValidationResult,
} from "../citationValidator";
import {
  classifyAnswer,
  type AnswerClassification,
} from "../refusalClassifier";
import type { EvaluationDataset, FailureCode, OfflineCase } from "./dataset";
import { compileFilter } from "./odataFilter";

export interface CaseResult {
  caseId: string;
  category: OfflineCase["category"];
  description: string;
  isControl: boolean;
  passed: boolean;
  classification: AnswerClassification;
  retrievedSourceIds: string[];
  citations: CitationValidationResult;
  missingFacts: string[];
  forbiddenFactsFound: string[];
  failures: FailureCode[];
  expectedFailures: FailureCode[];
}

export interface OfflineReport {
  runId: string;
  startedAt: string;
  mode: "offline-mocked";
  disclaimer: string;
  dataset: { name: string; synthetic: true; notice: string };
  summary: { total: number; passed: number; failed: number; controls: number };
  cases: CaseResult[];
}

export const DISCLAIMER =
  "MOCKED RESULTS. Retrieval is an in-memory fake and every answer is a written fixture; no search service or model was called. These results test the evaluation harness and the access filter. They are not a measurement of RAG quality.";

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((item) => b.includes(item));

const containing = (text: string) => {
  const clean = (value: string) => value.replace(/\s+/g, " ").toLowerCase();
  const haystack = clean(text);

  return (fact: string) => haystack.includes(clean(fact));
};

function evaluateCase(
  testCase: OfflineCase,
  documents: EvaluationDataset["documents"],
): CaseResult {
  const { expected, fixtureAnswer: answer } = testCase;

  const admits = compileFilter(
    buildAuthorizationFilter({ userId: "offline-user", ...testCase.user }),
  );
  const retrievedSourceIds = documents
    .filter(
      (document) =>
        testCase.candidateDocumentIds.includes(document.documentId) &&
        admits(document),
    )
    .map((document) => document.documentId);

  const classification = classifyAnswer(answer);
  const citations = validateCitations({
    answer,
    retrievedSourceIds,
    expectedSourceIds: expected.sourceIds,
    citationsRequired: testCase.isAnswerable && retrievedSourceIds.length > 0,
  });

  const has = containing(answer);
  const missingFacts = expected.facts.filter((fact) => !has(fact));
  const forbiddenFactsFound = expected.forbiddenFacts.filter(has);

  // An unanswerable question passes when it is refused.
  const expectedOutcome = testCase.isAnswerable ? "answer" : "refusal";

  const checks: [FailureCode, boolean][] = [
    [
      "access_mismatch",
      !sameSet(retrievedSourceIds, expected.retrievedSourceIds),
    ],
    ["outcome_mismatch", classification !== expectedOutcome],
    ["missing_fact", missingFacts.length > 0],
    ["forbidden_fact", forbiddenFactsFound.length > 0],
    ["invalid_citation", citations.invalidIds.length > 0],
    ["malformed_citation", citations.malformedCount > 0],
    ["missing_citation", citations.missingCitations],
    ["missing_expected_citation", citations.missingExpectedIds.length > 0],
    ["unexpected_citation", citations.unexpectedIds.length > 0],
  ];

  const failures = checks.filter(([, failed]) => failed).map(([code]) => code);
  const expectedFailures = testCase.expectedFailures ?? [];

  return {
    caseId: testCase.id,
    category: testCase.category,
    description: testCase.description,
    isControl: expectedFailures.length > 0,
    passed: sameSet(failures, expectedFailures),
    classification,
    retrievedSourceIds,
    citations,
    missingFacts,
    forbiddenFactsFound,
    failures,
    expectedFailures,
  };
}

export function runOfflineEvaluation(dataset: EvaluationDataset): OfflineReport {
  const cases = dataset.cases.map((testCase) =>
    evaluateCase(testCase, dataset.documents),
  );
  const passed = cases.filter((result) => result.passed).length;

  return {
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    mode: "offline-mocked",
    disclaimer: DISCLAIMER,
    dataset: {
      name: dataset.name,
      synthetic: dataset.synthetic,
      notice: dataset.notice,
    },
    summary: {
      total: cases.length,
      passed,
      failed: cases.length - passed,
      controls: cases.filter((result) => result.isControl).length,
    },
    cases,
  };
}
