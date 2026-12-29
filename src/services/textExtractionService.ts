// Describes a TXT or MD file as blocks. The text itself is kept in `sourceText`
// and chunked as it always was.
import type {
  NormalizedBlock,
  NormalizedDocument,
} from "../interfaces/normalizedDocument";

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

export function normalizeText(
  fileName: string,
  text: string,
  { markdown }: { markdown: boolean },
): NormalizedDocument {
  const blocks: NormalizedBlock[] = [];
  const source = { extractor: "text" } as const;
  let paragraph: string[] = [];
  let fence: string | undefined;

  const flush = () => {
    if (paragraph.length === 0) return;

    blocks.push({ type: "paragraph", content: paragraph.join("\n"), source });
    paragraph = [];
  };

  for (const line of text.split(/\r?\n/)) {
    const marker = markdown ? FENCE.exec(line)?.[1] : undefined;

    if (fence) {
      // Closed by the same character, at least as many times.
      if (marker?.startsWith(fence)) fence = undefined;
      paragraph.push(line);
      continue;
    }

    const heading = markdown ? HEADING.exec(line) : null;

    if (marker) {
      fence = marker;
      paragraph.push(line);
    } else if (heading?.[2]) {
      flush();
      blocks.push({
        type: "heading",
        level: heading[1]!.length,
        content: heading[2],
        source,
      });
    } else if (!line.trim()) {
      flush();
    } else {
      paragraph.push(line);
    }
  }

  flush();

  return { fileName, pageCount: 0, blocks, sourceText: text };
}
