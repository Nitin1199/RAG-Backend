// Splits a long text into overlapping windows for PII detection and combines
// what was found in them. Positions are UTF-16 units.
import type { PiiEntity } from "./piiService";

// The service limit is in text elements, which never outnumber `length`.
export const MAX_CHARACTERS = 5120;
export const WINDOW_CHARACTERS = 5000;
// An identifier of up to 256 characters is whole in at least one window, with
// over 350 characters of context on the side of the cut.
export const OVERLAP_CHARACTERS = 1000;
// How far before the hard limit a window may end at a space or line break.
const BREAK_SEARCH_CHARACTERS = 500;
// A detection this close to a cut may be part of a longer value.
export const CUT_MARGIN = 32;

export interface PiiWindow {
  // Where `text` begins in the whole text.
  start: number;
  text: string;
}

// Whether a position falls between the two halves of a surrogate pair.
export const splitsCharacter = (text: string, index: number) =>
  index > 0 &&
  /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(index - 1, index + 1));

// Exact slices: nothing is trimmed or normalized.
export function splitIntoWindows(text: string): PiiWindow[] {
  if (text.length <= MAX_CHARACTERS) return [{ start: 0, text }];

  const windows: PiiWindow[] = [];
  let start = 0;

  for (;;) {
    let end = Math.min(start + WINDOW_CHARACTERS, text.length);

    if (end < text.length) {
      const earliest = end - BREAK_SEARCH_CHARACTERS;
      const lastBreak = Math.max(
        text.lastIndexOf("\n", end - 1),
        text.lastIndexOf(" ", end - 1),
      );

      if (lastBreak >= earliest) end = lastBreak + 1;
      else if (splitsCharacter(text, end)) end -= 1;
    }

    windows.push({ start, text: text.slice(start, end) });

    if (end === text.length) return windows;

    start = end - OVERLAP_CHARACTERS;
    if (splitsCharacter(text, start)) start -= 1;
  }
}

export interface WindowDetection {
  window: PiiWindow;
  // Offset in the whole text.
  entity: PiiEntity;
}

// A detection near a cut is dropped only when one away from any cut contains
// all of it, so nothing found is left uncovered. Returns undefined when that is
// not so. Overlaps between the rest are left to redactPii.
export function reconcileDetections(
  detections: WindowDetection[],
  textLength: number,
): PiiEntity[] | undefined {
  const nearCut = ({ window, entity }: WindowDetection) => {
    const windowEnd = window.start + window.text.length;

    return (
      (window.start > 0 && entity.offset - window.start < CUT_MARGIN) ||
      (windowEnd < textLength &&
        windowEnd - (entity.offset + entity.length) < CUT_MARGIN)
    );
  };

  const complete = new Map<string, PiiEntity>();
  const doubtful: PiiEntity[] = [];

  for (const detection of detections) {
    const { entity } = detection;

    if (nearCut(detection)) doubtful.push(entity);
    // Windows that overlap report the same entity more than once.
    else {
      complete.set(
        `${entity.category}:${entity.offset}:${entity.length}`,
        entity,
      );
    }
  }

  const entities = [...complete.values()];

  const covered = (part: PiiEntity) =>
    entities.some(
      (whole) =>
        whole.offset <= part.offset &&
        whole.offset + whole.length >= part.offset + part.length,
    );

  return doubtful.every(covered) ? entities : undefined;
}
