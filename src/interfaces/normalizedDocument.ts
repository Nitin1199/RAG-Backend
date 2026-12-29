// What every extractor produces and the chunker consumes. Nothing here depends
// on an Azure SDK type.

export interface NormalizedDocument {
  fileName: string;
  // Page units reported by the extractor. 0 for TXT and MD, which have none.
  pageCount: number;
  blocks: NormalizedBlock[];
  // The decoded file of a TXT or MD document. When set, it is what gets chunked.
  sourceText?: string;
}

export type NormalizedBlock = HeadingBlock | ParagraphBlock | TableBlock;

interface BlockBase {
  content: string;
  // Set only for PDF: DOCX "pages" are billing units, not pages.
  pageStart?: number;
  pageEnd?: number;
  source: {
    extractor: "text" | "document-intelligence";
    // Position in the extracted text, which gives the reading order.
    offset?: number;
    // The Document Intelligence paragraph role.
    role?: string;
  };
}

export interface HeadingBlock extends BlockBase {
  type: "heading";
  level: number;
}

export interface ParagraphBlock extends BlockBase {
  type: "paragraph";
}

export interface TableCell {
  rowIndex: number;
  columnIndex: number;
  content: string;
  kind?: string;
  rowSpan?: number;
  columnSpan?: number;
}

export interface TableBlock extends BlockBase {
  type: "table";
  // `content` is the Markdown form.
  cells: TableCell[];
  rowCount: number;
  columnCount: number;
  // Leading rows that are column headers.
  headerRowCount: number;
  tableIndex: number;
}
