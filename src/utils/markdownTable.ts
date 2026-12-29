import type { TableCell } from "../interfaces/normalizedDocument";

const cellText = (text: string) =>
  text.replace(/\s+/g, " ").trim().replace(/\|/g, "\\|");

const row = (values: string[]) => `| ${values.join(" | ")} |`;

/**
 * A merged cell is repeated down the rows it spans, so each row can be read on
 * its own, and across columns only when it is a column header.
 */
export function renderMarkdownTable(
  cells: TableCell[],
  rowCount: number,
  columnCount: number,
  // For a source that never marks headers.
  { assumeHeaderRow = false } = {},
): { markdown: string; headerRowCount: number } {
  const grid = Array.from({ length: rowCount }, () =>
    new Array<string>(columnCount).fill(""),
  );
  const kinds = Array.from({ length: rowCount }, () => new Set<string>());

  for (const cell of cells) {
    const text = cellText(cell.content);
    const kind = cell.kind ?? "content";
    const rowEnd = Math.min(cell.rowIndex + (cell.rowSpan ?? 1), rowCount);
    const columnEnd = Math.min(
      cell.columnIndex + (cell.columnSpan ?? 1),
      columnCount,
    );

    for (let r = cell.rowIndex; r < rowEnd; r++) {
      if (text) kinds[r]!.add(kind);

      for (let c = cell.columnIndex; c < columnEnd; c++) {
        if (c === cell.columnIndex || kind === "columnHeader") {
          grid[r]![c] = text;
        }
      }
    }
  }

  let headerRowCount = 0;

  while (
    headerRowCount < rowCount &&
    kinds[headerRowCount]!.has("columnHeader") &&
    [...kinds[headerRowCount]!].every(
      (kind) => kind === "columnHeader" || kind === "stubHead",
    )
  ) {
    headerRowCount++;
  }

  if (assumeHeaderRow && rowCount > 1 && !cells.some((cell) => cell.kind)) {
    headerRowCount = 1;
  }

  const lines = grid.map(row);
  // Markdown needs a header row. Without a marked one it is left blank.
  const head =
    headerRowCount > 0
      ? lines.shift()!
      : row(new Array<string>(columnCount).fill(""));
  const separator = row(new Array<string>(columnCount).fill("---"));

  return {
    markdown: [head, separator, ...lines].join("\n"),
    headerRowCount,
  };
}
