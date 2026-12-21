const MAX_TITLE_LENGTH = 60;
const ELLIPSIS = "…";

/**
 * Build a readable conversation title from the first user question.
 * Collapses all whitespace (including newlines) and truncates on a word
 * boundary where possible. Returns null when there is nothing usable.
 */
export function generateConversationTitle(question: string): string | null {
  const normalized = question.replace(/\s+/g, " ").trim();

  if (!normalized) {
    return null;
  }

  // Array.from splits by code point, so emoji are never cut in half.
  const chars = Array.from(normalized);

  if (chars.length <= MAX_TITLE_LENGTH) {
    return normalized;
  }

  const truncated = chars.slice(0, MAX_TITLE_LENGTH - 1).join("");
  const lastSpace = truncated.lastIndexOf(" ");

  // Prefer cutting at a word boundary, unless that would discard most of the title.
  const cut =
    lastSpace > MAX_TITLE_LENGTH / 2
      ? truncated.slice(0, lastSpace)
      : truncated;

  return `${cut.trimEnd()}${ELLIPSIS}`;
}
