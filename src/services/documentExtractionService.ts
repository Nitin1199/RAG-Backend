// Turns the bytes of an uploaded file into a NormalizedDocument.
import { documentProcessingConfig } from "../config/documentProcessing";
import type { NormalizedDocument } from "../interfaces/normalizedDocument";
import { AppError } from "../utils/AppError";
import { fileExtension } from "../validators/documentFileValidator";
import {
  analyzeLayout,
  normalizeLayout,
} from "./documentIntelligenceService";
import { compareContent, describeGaps } from "./completenessService";
import { countPdfPages } from "./documentPreflightService";
import { readDocxSource, type SourceUnit } from "./docxSourceService";
import { normalizeText } from "./textExtractionService";

export function requiresAnalysis(fileName: string): boolean {
  const extension = fileExtension(fileName);

  return extension === "pdf" || extension === "docx";
}

const notIndexed = (message: string) => new AppError(message, 422);

async function analyse(
  content: Buffer,
  signal: AbortSignal | undefined,
) {
  const timeout = AbortSignal.timeout(documentProcessingConfig.analysisTimeoutMs);

  return analyzeLayout(
    content,
    signal ? AbortSignal.any([signal, timeout]) : timeout,
  );
}

async function extractPdf(
  fileName: string,
  content: Buffer,
  signal: AbortSignal | undefined,
): Promise<NormalizedDocument> {
  const { maxAnalysisPages } = documentProcessingConfig;
  const pages = await countPdfPages(content);

  if (pages > maxAnalysisPages) {
    throw new AppError(
      `The PDF has ${pages} pages; the limit is ${maxAnalysisPages}.`,
      422,
    );
  }

  const result = await analyse(content, signal);

  if (result.pages.length < pages) {
    throw notIndexed(
      `Only part of the document could be analysed (${result.pages.length} of ${pages} pages), so it was not indexed.`,
    );
  }

  return normalizeLayout(fileName, result, "pdf");
}

// The page count of a DOCX result is one however long the file is, so the text
// itself is compared with what would be indexed.
async function extractDocx(
  fileName: string,
  content: Buffer,
  signal: AbortSignal | undefined,
): Promise<NormalizedDocument> {
  const { maxDocxCharacters } = documentProcessingConfig;
  const source: SourceUnit[] = readDocxSource(content);
  const characters = source.map((unit) => unit.text).join("\n").length;

  if (characters === 0) {
    throw new AppError("The file contains no text.", 422);
  }

  // A cost limit of this application, not of the service.
  if (characters > maxDocxCharacters) {
    throw new AppError(
      `The Word document has ${characters} characters of text; the limit is ${maxDocxCharacters}.`,
      422,
    );
  }

  const result = await analyse(content, signal);
  const document = normalizeLayout(fileName, result, "docx");
  const gaps = describeGaps(compareContent(source, document.blocks));

  if (gaps) {
    throw notIndexed(
      `The analysis does not match the file (${gaps}), so it was not indexed.`,
    );
  }

  return document;
}

export async function extractDocument(
  fileName: string,
  content: Buffer,
  { signal }: { signal?: AbortSignal | undefined } = {},
): Promise<NormalizedDocument> {
  if (!requiresAnalysis(fileName)) {
    // Markdown is indexed as written. Decoding drops a byte order mark.
    const text = new TextDecoder().decode(content);

    if (!text.trim()) {
      throw new AppError("The file contains no text.", 422);
    }

    return normalizeText(fileName, text, {
      markdown: fileExtension(fileName) === "md",
    });
  }

  const extract = fileExtension(fileName) === "pdf" ? extractPdf : extractDocx;
  const document = await extract(fileName, content, signal);

  if (document.blocks.length === 0) {
    throw new AppError("The file contains no text.", 422);
  }

  return document;
}
