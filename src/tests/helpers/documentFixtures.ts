// Small PDF and DOCX files, layout results, and a Document Intelligence service
// that answers behind the real SDK client. Nothing leaves the process.
import "./testEnv";

import { createHttpHeaders } from "@azure/core-rest-pipeline";
import { zipSync } from "fflate";

import { documentIntelligenceClient } from "../../config/documentIntelligence";

export const DOCX_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

// A valid PDF of empty pages.
export function makePdf(pages: number): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from(
      { length: pages },
      (_, i) => `${i + 3} 0 R`,
    ).join(" ")}] >>`,
    ...Array.from(
      { length: pages },
      () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>",
    ),
  ];
  let text = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = text.length;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = text.length;

  text +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xref}\n%%EOF\n`;

  return Buffer.from(text, "latin1");
}

const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export const run = (text: string, properties = "") =>
  `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;

export const para = (text: string) => `<w:p>${run(text)}</w:p>`;

// A cell is plain text, or XML of its own.
export const tableXml = (rows: string[][]) =>
  `<w:tbl>${rows
    .map(
      (row) =>
        `<w:tr>${row
          .map((cell) => `<w:tc>${cell.startsWith("<") ? cell : para(cell)}</w:tc>`)
          .join("")}</w:tr>`,
    )
    .join("")}</w:tbl>`;

// A DOCX from body XML, with other parts given by name, such as `footnotes`.
export function makeDocxXml(
  body: string,
  parts: Record<string, string> = {},
): Buffer {
  const files: Record<string, Uint8Array> = {
    "word/document.xml": Buffer.from(
      `<?xml version="1.0"?><w:document><w:body>${body}</w:body></w:document>`,
    ),
  };

  for (const [name, xml] of Object.entries(parts)) {
    files[`word/${name}.xml`] = Buffer.from(`<?xml version="1.0"?>${xml}`);
  }

  return Buffer.from(zipSync(files));
}

export const makeDocx = (paragraphs: string[]) =>
  makeDocxXml(paragraphs.map(para).join(""));

interface Part {
  content: string;
  role?: string;
  page?: number;
}

// A result whose paragraphs follow one another in `content`.
export function layout(parts: Part[], pageCount?: number): any {
  let offset = 0;
  const paragraphs = parts.map(({ content, role, page }) => {
    const paragraph = {
      content,
      ...(role && { role }),
      spans: [{ offset, length: content.length }],
      ...(page && {
        boundingRegions: [
          { pageNumber: page, polygon: [0, 0, 1, 0, 1, 1, 0, 1] },
        ],
      }),
    };
    offset += content.length + 1;
    return paragraph;
  });
  const pages = pageCount ?? Math.max(1, ...parts.map((part) => part.page ?? 1));

  return {
    content: parts.map((part) => part.content).join("\n"),
    pages: Array.from({ length: pages }, (_, i) => ({ pageNumber: i + 1 })),
    paragraphs,
    tables: [],
  };
}

export function fakeDocumentIntelligence() {
  let result: any;
  let failure: { status: number; body: unknown } | undefined;

  const fake = {
    submitted: 0,
    requests: [] as { url: string; body?: unknown }[],
    onSubmit: () => {},
    reset(next: any, error?: { status: number; body: unknown }) {
      result = next;
      failure = error;
      fake.submitted = 0;
      fake.requests = [];
      fake.onSubmit = () => {};
    },
  };

  documentIntelligenceClient.pipeline.addPolicy({
    name: "fake-document-intelligence",
    async sendRequest(request) {
      fake.requests.push({ url: request.url, body: request.body });

      const respond = (
        status: number,
        body?: unknown,
        headers: Record<string, string> = {},
      ) => ({
        request,
        status,
        headers: createHttpHeaders({
          "content-type": "application/json",
          ...headers,
        }),
        bodyAsText: body === undefined ? "" : JSON.stringify(body),
      });

      if (request.method === "POST") {
        fake.submitted++;
        fake.onSubmit();
        if (request.abortSignal?.aborted) {
          throw Object.assign(new Error("Aborted"), { name: "AbortError" });
        }

        if (failure) return respond(failure.status, failure.body);

        return respond(202, undefined, {
          "operation-location": `https://test.invalid/documentintelligence/documentModels/prebuilt-layout/analyzeResults/1?api-version=2024-11-30`,
          "retry-after": "0",
        });
      }

      return respond(200, { status: "succeeded", analyzeResult: result });
    },
  });

  return fake;
}
