// Checks that everything read from a DOCX file is in the blocks to be indexed.
// Whole words are compared exactly: only whitespace differences are ignored, so
// two different numbers or identifiers are never taken for the same one.
import type { NormalizedBlock } from "../interfaces/normalizedDocument";
import type { SourceUnit } from "./docxSourceService";

const MAX_LOCATIONS = 3;

// A soft hyphen only marks where a line may break.
const words = (text: string) =>
  text.normalize("NFC").replace(/\u00ad/g, "").split(/\s+/).filter(Boolean);

const blockText = (block: NormalizedBlock) =>
  block.type === "table"
    ? [...block.cells]
        .sort((a, b) => a.rowIndex - b.rowIndex || a.columnIndex - b.columnIndex)
        .map((cell) => cell.content)
        .join(" ")
    : block.content;

function positionsByWord(haystack: string[]) {
  const positions = new Map<string, number[]>();

  haystack.forEach((word, i) => {
    const known = positions.get(word);

    if (known) known.push(i);
    else positions.set(word, [i]);
  });

  return positions;
}

export interface CompletenessResult {
  total: number;
  missing: string[];
  outOfOrder: string[];
}

export function compareContent(
  units: SourceUnit[],
  blocks: NormalizedBlock[],
): CompletenessResult {
  const haystack = words(blocks.map(blockText).join(" "));
  const positions = positionsByWord(haystack);
  const needles = units
    .map((unit) => ({ unit, words: words(unit.text) }))
    .filter((needle) => needle.words.length > 0);

  // The first place at or after `from` where the words appear and are free.
  function find(needle: string[], from: number, used: Uint8Array) {
    const starts = positions.get(needle[0]!) ?? [];
    let low = 0;
    let high = starts.length;

    while (low < high) {
      const middle = (low + high) >> 1;

      if (starts[middle]! < from) low = middle + 1;
      else high = middle;
    }

    for (let i = low; i < starts.length; i++) {
      const start = starts[i]!;

      if (needle.every((word, k) => haystack[start + k] === word && !used[start + k])) {
        return start;
      }
    }

    return -1;
  }

  // Each occurrence in the file needs its own occurrence in the result. Longest
  // first, so a short text is not counted inside a longer one.
  const used = new Uint8Array(haystack.length);
  const missing: string[] = [];
  const present = new Set<SourceUnit>();

  for (const needle of [...needles].sort((a, b) => b.words.length - a.words.length)) {
    const start = find(needle.words, 0, used);

    if (start < 0) {
      missing.push(needle.unit.location);
    } else {
      used.fill(1, start, start + needle.words.length);
      present.add(needle.unit);
    }
  }

  const outOfOrder: string[] = [];
  const free = new Uint8Array(haystack.length);
  let cursor = 0;

  for (const { unit, words: needle } of needles) {
    if (!unit.ordered || !present.has(unit)) continue;

    const start = find(needle, cursor, free);

    if (start < 0) outOfOrder.push(unit.location);
    else cursor = start + needle.length;
  }

  return { total: needles.length, missing, outOfOrder };
}

// Counts and positions only: the message is stored and must not quote the file.
export function describeGaps({
  total,
  missing,
  outOfOrder,
}: CompletenessResult): string | null {
  const parts = [
    ["missing or changed", missing],
    ["out of order", outOfOrder],
  ] as const;
  const found = parts
    .filter(([, locations]) => locations.length > 0)
    .map(
      ([label, locations]) =>
        `${locations.length} of ${total} text blocks ${label}, ` +
        `first in ${locations.slice(0, MAX_LOCATIONS).join(", ")}`,
    );

  return found.length > 0 ? found.join("; ") : null;
}
