
import type {
  NormalizedBlock,
  NormalizedDocument,
  TableBlock,
} from "../interfaces/normalizedDocument";

export interface DocumentChunk {
  id: string;
  documentId: string;
  title: string;
  content: string;
  businessUnit: string,
  accessLevel: string,
  accessGroups: string[],
  // For citations. Not stored in the search index.
  pageStart?: number;
  pageEnd?: number;
}

// Cuts already normalised text into overlapping pieces at word boundaries.
function splitText(text: string, chunkSize: number, overlap: number): string[] {
  const pieces: string[] = [];
  let start = 0;

  while (start < text.length) {
    let end = Math.min(start + chunkSize, text.length);

    // Prefer ending at a word boundary.
    if (end < text.length) {
      const lastSpace = text.lastIndexOf(" ", end);

      if (lastSpace > start) {
        end = lastSpace;
      }
    }

    const content = text.slice(start, end).trim();

    if (content) pieces.push(content);

    if (end >= text.length) {
      break;
    }

    // For pieces larger than twice the overlap this is `end - overlap`. The
    // guard stops a short piece from looping.
    start = end - overlap > start ? end - overlap : end;
  }

  return pieces;
}

function assertChunkOptions(chunkSize: number, overlap: number) {
  if (chunkSize <= 0 || overlap < 0 || overlap >= chunkSize) {
    throw new Error("Invalid chunk size or overlap");
  }
}

export function splitIntoChunks(
  text: string,
  documentId: string,
  title: string,
  businessUnit: string,
  accessLevel: string,
  accessGroups: string[],
  chunkSize = 1000,
  overlap = 150
): DocumentChunk[] {
  assertChunkOptions(chunkSize, overlap);

  const normalizedText = text.replace(/\s+/g, " ").trim();

  return splitText(normalizedText, chunkSize, overlap).map(
    (content, index) => ({
      id: `${documentId}-${index}`,
      documentId,
      title,
      content,
      businessUnit,
      accessLevel,
      accessGroups,
    }),
  );
}

interface Piece {
  content: string;
  pageStart?: number;
  pageEnd?: number;
}

function withPages(content: string, blocks: NormalizedBlock[]): Piece {
  const starts = blocks.flatMap((block) => block.pageStart ?? []);
  const ends = blocks.flatMap((block) => block.pageEnd ?? []);

  return {
    content,
    ...(starts.length > 0 && { pageStart: Math.min(...starts) }),
    ...(ends.length > 0 && { pageEnd: Math.max(...ends) }),
  };
}

// The end of a chunk, starting at a word, to repeat at the start of the next.
function tail(text: string, length: number): string {
  if (text.length <= length) return text;

  const cut = text.slice(-length);
  const space = cut.indexOf(" ");

  return space < 0 ? "" : cut.slice(space + 1);
}

// Splits a table by rows, repeating its header in every piece.
function splitTable(
  table: TableBlock,
  size: number,
  overlap: number,
): string[] {
  if (table.content.length <= size) return [table.content];

  const lines = table.content.split("\n");
  const headerLines = Math.max(table.headerRowCount, 1) + 1;
  const header = lines.slice(0, headerLines).join("\n");
  const rows = lines.slice(headerLines);
  const room = size - header.length - 1;

  // Too big a header to repeat.
  if (rows.length === 0 || room < size / 3) {
    return splitText(
      table.content.replace(/\s+/g, " "),
      size,
      Math.min(overlap, size - 1),
    );
  }

  const pieces: string[] = [];
  let group: string[] = [];
  const flush = () => {
    if (group.length > 0) pieces.push([header, ...group].join("\n"));
    group = [];
  };

  for (const row of rows) {
    // A row too long for one chunk is cut, under the same header.
    if (row.length > room) {
      flush();
      for (const part of splitText(row, room, Math.min(overlap, room - 1))) {
        pieces.push(`${header}\n${part}`);
      }
      continue;
    }

    if ([...group, row].join("\n").length > room) flush();
    group.push(row);
  }

  flush();

  return pieces;
}

// Paragraphs stay whole where they fit, under the headings they belong to, and
// each table gets chunks of its own.
function splitBlocks(
  blocks: NormalizedBlock[],
  chunkSize: number,
  overlap: number,
): Piece[] {
  const pieces: Piece[] = [];
  const headings: { block: NormalizedBlock & { level: number }; used: boolean }[] =
    [];
  // Headings with nothing under them, waiting to lead the next chunk. A DOCX
  // gives every heading the same level, so this is common.
  let orphans: NormalizedBlock[] = [];
  let body = "";
  let bodyBlocks: NormalizedBlock[] = [];

  const headingLimit = Math.floor(chunkSize / 4);
  const headingPath = () =>
    headings.map(({ block }) => block.content).join(" > ");

  const headingLines = (path: string) =>
    [...orphans.map((block) => block.content), path].filter(Boolean).join("\n");

  // Never longer than the limit: see where headings are added.
  const prefix = () => {
    const lines = headingLines(headingPath());

    return lines ? `${lines}\n` : "";
  };

  const emit = (content: string, sources: NormalizedBlock[]) => {
    headings.forEach((heading) => (heading.used = true));
    pieces.push(
      withPages(prefix() + content, [
        ...orphans,
        ...headings.map(({ block }) => block),
        ...sources,
      ]),
    );
    orphans = [];
  };

  const flush = () => {
    if (body) emit(body, bodyBlocks);
    body = "";
    bodyBlocks = [];
  };

  // Headings that cannot lead another chunk get their own, so none is lost.
  const flushOrphans = () => {
    const text = orphans.map((block) => block.content).join("\n");

    for (const content of splitText(text, chunkSize, overlap)) {
      pieces.push(withPages(content, orphans));
    }
    orphans = [];
  };

  const close = (level: number) => {
    while (headings.length > 0 && headings.at(-1)!.block.level >= level) {
      const last = headings.at(-1)!;

      if (!last.used) {
        orphans.push({ ...last.block, content: headingPath() });
        headings.forEach((heading) => (heading.used = true));
        // Too much to lead another chunk.
        if (orphans.map((block) => block.content).join("\n").length > headingLimit) {
          flushOrphans();
        }
      }

      headings.pop();
    }
  };

  for (const block of blocks) {
    if (block.type === "heading") {
      flush();
      close(block.level);

      const path = () =>
        [headingPath(), block.content].filter(Boolean).join(" > ");

      if (headingLines(path()).length > headingLimit) flushOrphans();

      // A heading too long to repeat is kept whole, as ordinary text.
      if (headingLines(path()).length <= headingLimit) {
        headings.push({ block, used: false });
        continue;
      }
    }

    const size = chunkSize - prefix().length;

    if (block.type === "table") {
      flush();
      for (const content of splitTable(block, size, overlap)) {
        emit(content, [block]);
      }
      continue;
    }

    const text = block.content.replace(/\s+/g, " ").trim();

    if (!text) continue;

    if (text.length > size) {
      flush();
      for (const content of splitText(
        text,
        size,
        Math.min(overlap, size - 1),
      )) {
        emit(content, [block]);
      }
      continue;
    }

    if (body && body.length + 1 + text.length > size) {
      const carried = tail(body, overlap);
      const from = bodyBlocks.at(-1)!;

      flush();

      if (carried && carried.length + 1 + text.length <= size) {
        body = carried;
        bodyBlocks = [from];
      }
    }

    body = body ? `${body}\n${text}` : text;
    bodyBlocks.push(block);
  }

  flush();
  close(0);
  flushOrphans();

  return pieces;
}

/**
 * The chunks of an extracted document. The same input always gives the same
 * chunks and IDs. Plain strings, TXT and MD are cut as `splitIntoChunks` does.
 */
export function chunkDocument(
  content: string | NormalizedDocument,
  documentId: string,
  title: string,
  businessUnit: string,
  accessLevel: string,
  accessGroups: string[],
  chunkSize = 1000,
  overlap = 150,
): DocumentChunk[] {
  const text = typeof content === "string" ? content : content.sourceText;

  if (text !== undefined) {
    return splitIntoChunks(
      text,
      documentId,
      title,
      businessUnit,
      accessLevel,
      accessGroups,
      chunkSize,
      overlap,
    );
  }

  assertChunkOptions(chunkSize, overlap);

  const { blocks } = content as NormalizedDocument;

  return splitBlocks(blocks, chunkSize, overlap).map((piece, index) => ({
    id: `${documentId}-${index}`,
    documentId,
    title,
    businessUnit,
    accessLevel,
    accessGroups,
    ...piece,
  }));
}
