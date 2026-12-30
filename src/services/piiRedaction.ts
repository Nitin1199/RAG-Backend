import { splitsCharacter } from "./piiChunking";
import { PiiServiceError, type PiiCategory, type PiiEntity } from "./piiService";

const PLACEHOLDERS: Record<PiiCategory, string> = {
  email: "[EMAIL]",
  phone: "[PHONE]",
  card: "[CREDIT_CARD]",
  bank: "[BANK_IDENTIFIER]",
  government: "[GOVERNMENT_ID]",
};

// The message quotes neither the text nor the entities.
const failure = () =>
  new PiiServiceError("unexpected", "PII redaction failed.");

// Replaces each entity with its placeholder and keeps everything else exactly.
// Offsets are UTF-16 positions. Throws rather than skipping an entity it cannot
// place, so a sensitive value is never passed through.
export function redactPii(text: string, entities: PiiEntity[]): string {
  const ranges = entities
    .map(({ category, offset, length }) => {
      const end = offset + length;

      if (
        !Object.hasOwn(PLACEHOLDERS, category) ||
        !Number.isInteger(offset) ||
        !Number.isInteger(length) ||
        offset < 0 ||
        length <= 0 ||
        end > text.length ||
        splitsCharacter(text, offset) ||
        splitsCharacter(text, end)
      ) {
        throw failure();
      }

      return { category, start: offset, end };
    })
    .sort((a, b) => a.start - b.start);

  // Duplicates and overlaps of one category become one range covering both.
  // Overlapping categories are ambiguous. Adjacent ranges stay separate.
  const merged: typeof ranges = [];

  for (const range of ranges) {
    const previous = merged.at(-1);

    if (!previous || range.start >= previous.end) {
      merged.push(range);
    } else if (range.category === previous.category) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      throw failure();
    }
  }

  let redacted = "";
  let position = 0;

  for (const { category, start, end } of merged) {
    redacted += text.slice(position, start) + PLACEHOLDERS[category];
    position = end;
  }

  return redacted + text.slice(position);
}
