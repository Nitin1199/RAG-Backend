// The only module that knows the shape of Document Intelligence responses.
import {
  getLongRunningPoller,
  isUnexpected,
  type AnalyzeOperationOutput,
  type AnalyzeResultOutput,
  type DocumentParagraphOutput,
  type DocumentTableOutput,
} from "@azure-rest/ai-document-intelligence";

import { documentIntelligenceClient } from "../config/documentIntelligence";
import { config } from "../config/env";
import type {
  NormalizedBlock,
  NormalizedDocument,
  TableCell,
} from "../interfaces/normalizedDocument";
import { AppError } from "../utils/AppError";
import { renderMarkdownTable } from "../utils/markdownTable";

// Repeated on every page, so not part of the text.
const PAGE_FURNITURE = new Set(["pageHeader", "pageFooter", "pageNumber"]);
const HEADING_LEVELS: Record<string, number> = {
  title: 1,
  sectionHeading: 2,
};

type Region = NonNullable<DocumentParagraphOutput["boundingRegions"]>[number];
type Span = DocumentParagraphOutput["spans"][number];

// Only codes: service messages can quote the document or the request.
function failure(body: unknown, status?: string): AppError {
  const { error } = (body ?? {}) as {
    error?: { code?: unknown; innererror?: { code?: unknown } };
  };
  const details = [
    status && `status ${status}`,
    ...[error?.code, error?.innererror?.code].filter(
      (code) => typeof code === "string" && /^[\w.]+$/.test(code),
    ),
  ].filter(Boolean);

  return new AppError(
    `Document analysis failed${details.length ? ` (${details.join(", ")})` : ""}.`,
    502,
  );
}

export async function analyzeLayout(
  content: Buffer,
  abortSignal: AbortSignal,
): Promise<AnalyzeResultOutput> {
  let body: AnalyzeOperationOutput;

  try {
    const initial = await documentIntelligenceClient
      .path(
        "/documentModels/{modelId}:analyze",
        config.documentIntelligenceModelId,
      )
      .post({
        contentType: "application/json",
        // Makes span offsets match JavaScript string positions.
        queryParameters: { stringIndexType: "utf16CodeUnit" },
        body: { base64Source: content.toString("base64") },
        abortSignal,
      });

    if (isUnexpected(initial)) throw failure(initial.body, initial.status);

    const poller = getLongRunningPoller(documentIntelligenceClient, initial);
    const response = await poller.pollUntilDone({ abortSignal });

    if (isUnexpected(response)) throw failure(response.body, response.status);

    body = response.body as AnalyzeOperationOutput;
  } catch (error) {
    if (error instanceof AppError) throw error;

    if (abortSignal.aborted) {
      throw new AppError("Document analysis did not finish in time.", 504);
    }

    // SDK errors can carry the request, so only the status is kept.
    const { statusCode } = (error ?? {}) as { statusCode?: unknown };

    throw failure(
      undefined,
      typeof statusCode === "number" ? String(statusCode) : undefined,
    );
  }

  const result = body?.analyzeResult;

  if (
    body?.status !== "succeeded" ||
    !result ||
    typeof result.content !== "string" ||
    !Array.isArray(result.pages) ||
    result.pages.length === 0
  ) {
    throw new AppError("Document analysis returned an invalid response.", 502);
  }

  return result;
}

const within = (span: Span, outer: Span) =>
  span.offset >= outer.offset &&
  span.offset + span.length <= outer.offset + outer.length;

function bounds({ polygon }: Region) {
  const xs = polygon.filter((_, i) => i % 2 === 0);
  const ys = polygon.filter((_, i) => i % 2 === 1);

  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}

// Whether the centre of `inner` lies inside `outer`, on the same page.
function inside(inner: Region, outer: Region) {
  if (inner.pageNumber !== outer.pageNumber) return false;

  const a = bounds(inner);
  const b = bounds(outer);
  const x = (a.left + a.right) / 2;
  const y = (a.top + a.bottom) / 2;

  return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

// Table text also appears in `paragraphs`. Position decides, never text alone:
// the same words may occur elsewhere in the document.
function isTableContent(
  paragraph: DocumentParagraphOutput,
  tables: DocumentTableOutput[],
) {
  const spans = paragraph.spans ?? [];
  const bySpan =
    spans.length > 0 &&
    spans.every((span) =>
      tables.some((table) => table.spans.some((t) => within(span, t))),
    );

  if (bySpan) return true;

  const text = squash(paragraph.content);
  const regions = paragraph.boundingRegions ?? [];

  return (
    regions.length > 0 &&
    tables.some(
      (table) =>
        regions.every((region) =>
          (table.boundingRegions ?? []).some((outer) => inside(region, outer)),
        ) && table.cells.some((cell) => squash(cell.content) === text),
    )
  );
}

function pageRange(regions: Region[] | undefined, includePages: boolean) {
  const pages = (regions ?? []).map((region) => region.pageNumber);

  return includePages && pages.length > 0
    ? { pageStart: Math.min(...pages), pageEnd: Math.max(...pages) }
    : {};
}

export function normalizeLayout(
  fileName: string,
  result: AnalyzeResultOutput,
  format: "pdf" | "docx",
): NormalizedDocument {
  // A DOCX "page" is a billing unit, not a page.
  const includePages = format === "pdf";
  const extractor = "document-intelligence";
  const tables = result.tables ?? [];
  const blocks: NormalizedBlock[] = [];

  // A table with no text has nothing to index.
  for (const [tableIndex, table] of tables.entries()) {
    if (!table.cells.some((cell) => cell.content.trim())) continue;

    const cells: TableCell[] = table.cells.map((cell) => ({
      rowIndex: cell.rowIndex,
      columnIndex: cell.columnIndex,
      content: cell.content,
      ...(cell.kind && { kind: cell.kind }),
      ...(cell.rowSpan && { rowSpan: cell.rowSpan }),
      ...(cell.columnSpan && { columnSpan: cell.columnSpan }),
    }));
    const { markdown, headerRowCount } = renderMarkdownTable(
      cells,
      table.rowCount,
      table.columnCount,
      // DOCX cells come back without a kind, even for a marked header row.
      { assumeHeaderRow: format === "docx" },
    );

    blocks.push({
      type: "table",
      content: markdown,
      cells,
      rowCount: table.rowCount,
      columnCount: table.columnCount,
      headerRowCount,
      tableIndex,
      ...pageRange(table.boundingRegions, includePages),
      source: {
        extractor,
        ...(table.spans.length > 0 && {
          offset: Math.min(...table.spans.map((span) => span.offset)),
        }),
      },
    });
  }

  // Captions and footnotes are not cells, so they are kept as paragraphs.
  const kept = new Set(
    tables
      .flatMap((table) => [table.caption, ...(table.footnotes ?? [])])
      .flatMap((note) => note?.spans ?? [])
      .map((span) => span.offset),
  );

  for (const paragraph of result.paragraphs ?? []) {
    const { role } = paragraph;
    const content = squash(paragraph.content ?? "");
    const offset = paragraph.spans?.[0]?.offset;

    if (!content || (role && PAGE_FURNITURE.has(role))) continue;

    const isNote = offset !== undefined && kept.has(offset);

    if (!isNote && isTableContent(paragraph, tables)) continue;

    const base = {
      content,
      ...pageRange(paragraph.boundingRegions, includePages),
      source: {
        extractor,
        ...(offset !== undefined && { offset }),
        ...(role && { role }),
      },
    } as const;
    // Only an explicit role makes a heading.
    const level = role ? HEADING_LEVELS[role] : undefined;

    blocks.push(
      level
        ? { type: "heading", level, ...base }
        : { type: "paragraph", ...base },
    );
  }

  // Reading order. The sort is stable for blocks without a position.
  blocks.sort((a, b) => (a.source.offset ?? 0) - (b.source.offset ?? 0));

  return { fileName, pageCount: result.pages?.length ?? 0, blocks };
}
