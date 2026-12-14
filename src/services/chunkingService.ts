
export interface DocumentChunk {
  id: string;
  documentId: string;
  title: string;
  content: string;
  businessUnit: string,
  accessLevel: string,
  accessGroups: string[],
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
  if (chunkSize <= 0 || overlap < 0 || overlap >= chunkSize) {
    throw new Error("Invalid chunk size or overlap");
  }

  const normalizedText = text.replace(/\s+/g, " ").trim();

  if (!normalizedText) {
    return [];
  }

  const chunks: DocumentChunk[] = [];
  let start = 0;
  let index = 0;

  while (start < normalizedText.length) {
    let end = Math.min(start + chunkSize, normalizedText.length);

    // Prefer ending at a word boundary.
    if (end < normalizedText.length) {
      const lastSpace = normalizedText.lastIndexOf(" ", end);

      if (lastSpace > start) {
        end = lastSpace;
      }
    }

    const content = normalizedText.slice(start, end).trim();

    if (content) {
      chunks.push({
        id: `${documentId}-${index}`,
        documentId,
        title,
        content,
        businessUnit,
        accessLevel,
        accessGroups,
      });

      index++;
    }

    if (end >= normalizedText.length) {
      break;
    }

    start = end - overlap;
  }

  return chunks;
}
