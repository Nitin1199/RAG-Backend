// Checks the inline [Source: documentId] citations of an answer against the
// sources that were retrieved for it. It checks IDs only, not whether the
// cited document supports the claim.

export interface CitationValidationInput {
  answer: string;
  // One entry per retrieved chunk is fine; duplicates are ignored.
  retrievedSourceIds: string[];
  // Leave out to skip the expected/unexpected comparison.
  expectedSourceIds?: string[];
  // Whether an answer without any citation counts as missing them.
  citationsRequired: boolean;
}

export interface CitationValidationResult {
  // Unique, in order of first appearance.
  citedIds: string[];
  // Cited and retrieved.
  validIds: string[];
  // Cited but never retrieved: fabricated or mistyped.
  invalidIds: string[];
  // Retrieved but not cited.
  unusedSourceIds: string[];
  // Citation markers that name no ID, or are never closed.
  malformedCount: number;
  missingCitations: boolean;
  // Expected but not cited.
  missingExpectedIds: string[];
  // Cited but not expected.
  unexpectedIds: string[];
}

const MARKER = /\[\s*sources?\s*:/gi;
const CITATION = /\[\s*sources?\s*:([^\[\]]*)\]/gi;

export function extractCitations(answer: string): {
  ids: string[];
  malformedCount: number;
} {
  const ids: string[] = [];
  let closed = 0;
  let empty = 0;

  for (const [, content = ""] of answer.matchAll(CITATION)) {
    closed++;

    // "[Source: a, b]" and "[Source: a; Source: b]" name two documents.
    const named = content
      .split(/[,;]/)
      .map((part) => part.replace(/^\s*sources?\s*:/i, "").trim())
      .filter(Boolean);

    if (named.length === 0) empty++;
    ids.push(...named);
  }

  const markers = answer.match(MARKER)?.length ?? 0;

  return { ids: [...new Set(ids)], malformedCount: markers - closed + empty };
}

export function validateCitations({
  answer,
  retrievedSourceIds,
  expectedSourceIds,
  citationsRequired,
}: CitationValidationInput): CitationValidationResult {
  const { ids: citedIds, malformedCount } = extractCitations(answer);
  const retrieved = new Set(retrievedSourceIds);
  const cited = new Set(citedIds);
  const expected = expectedSourceIds && new Set(expectedSourceIds);

  return {
    citedIds,
    validIds: citedIds.filter((id) => retrieved.has(id)),
    invalidIds: citedIds.filter((id) => !retrieved.has(id)),
    unusedSourceIds: [...retrieved].filter((id) => !cited.has(id)),
    malformedCount,
    missingCitations: citationsRequired && citedIds.length === 0,
    missingExpectedIds: expected
      ? [...expected].filter((id) => !cited.has(id))
      : [],
    unexpectedIds: expected ? citedIds.filter((id) => !expected.has(id)) : [],
  };
}
