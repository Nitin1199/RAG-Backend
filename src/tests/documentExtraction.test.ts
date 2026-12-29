import {
  fakeDocumentIntelligence,
  layout,
  makePdf,
} from "./helpers/documentFixtures";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extractDocument } from "../services/documentExtractionService";
import { normalizeLayout } from "../services/documentIntelligenceService";
import { countPdfPages } from "../services/documentPreflightService";
import { normalizeText } from "../services/textExtractionService";

const analysis = fakeDocumentIntelligence();
const summary = (blocks: { type: string; content: string }[]) =>
  blocks.map((block) => [block.type, block.content]);
const region = (pageNumber: number, top: number, bottom: number) => ({
  pageNumber,
  polygon: [0, top, 6, top, 6, bottom, 0, bottom],
});

describe("TXT and Markdown", () => {
  it("splits text into paragraphs and keeps the source", () => {
    const text = "# not a heading\nsame paragraph\n\nSecond.";
    const document = normalizeText("a.txt", text, { markdown: false });

    assert.equal(document.sourceText, text);
    assert.equal(document.pageCount, 0);
    assert.deepEqual(summary(document.blocks), [
      ["paragraph", "# not a heading\nsame paragraph"],
      ["paragraph", "Second."],
    ]);
  });

  it("finds Markdown headings, but not inside code", () => {
    const text = [
      "# Title #",
      "Intro",
      "## Setup",
      "```sh",
      "# a comment",
      "```",
      "#hashtag",
    ].join("\r\n");
    const { blocks } = normalizeText("a.md", text, { markdown: true });

    assert.deepEqual(summary(blocks), [
      ["heading", "Title"],
      ["paragraph", "Intro"],
      ["heading", "Setup"],
      ["paragraph", "```sh\n# a comment\n```\n#hashtag"],
    ]);
    assert.deepEqual(
      blocks.flatMap((block) => (block.type === "heading" ? block.level : [])),
      [1, 2],
    );
  });

  it("does not send text files for analysis", async () => {
    analysis.reset(layout([]));

    await extractDocument("a.md", Buffer.from("# Hi"));

    assert.equal(analysis.requests.length, 0);
    await assert.rejects(
      extractDocument("a.txt", Buffer.from(" \n ")),
      /contains no text/,
    );
  });
});

describe("layout normalization", () => {
  // "Title", "Intro", "Limits" heading, a 3x2 table, then text repeating a cell.
  function tableResult(): any {
    const texts = [
      "Title",
      "Intro",
      "Limits",
      "Plan",
      "Pages",
      "Free",
      "2",
      "Paid",
      "2000",
      "Free",
    ];
    const result = layout(texts.map((content) => ({ content, page: 1 })));
    const [title, , heading, ...rest] = result.paragraphs;
    const cells = rest.slice(0, 6);

    title.role = "title";
    heading.role = "sectionHeading";
    result.tables = [
      {
        rowCount: 3,
        columnCount: 2,
        spans: [
          {
            offset: cells[0].spans[0].offset,
            length:
              cells[5].spans[0].offset + 4 - cells[0].spans[0].offset,
          },
        ],
        cells: cells.map((paragraph: any, i: number) => ({
          rowIndex: Math.floor(i / 2),
          columnIndex: i % 2,
          content: paragraph.content,
          spans: paragraph.spans,
          ...(i < 2 && { kind: "columnHeader" }),
        })),
      },
    ];
    // Out of order, as the order must come from the spans.
    result.paragraphs.reverse();

    return result;
  }

  it("rebuilds tables, in reading order, without duplicate cells", () => {
    const document = normalizeLayout("a.pdf", tableResult(), "pdf");

    assert.deepEqual(summary(document.blocks), [
      ["heading", "Title"],
      ["paragraph", "Intro"],
      ["heading", "Limits"],
      ["table", "| Plan | Pages |\n| --- | --- |\n| Free | 2 |\n| Paid | 2000 |"],
      // The same word as a cell, outside the table.
      ["paragraph", "Free"],
    ]);

    const table = document.blocks[3]!;
    assert.ok(table.type === "table");
    assert.equal(table.rowCount, 3);
    assert.equal(table.columnCount, 2);
    assert.equal(table.headerRowCount, 1);
    assert.equal(table.tableIndex, 0);
    assert.equal(table.cells.length, 6);
  });

  it("uses bounding regions when spans do not match", () => {
    const result = layout([
      { content: "Free", page: 1 },
      { content: "Free", page: 1 },
    ]);
    result.paragraphs[0].boundingRegions = [region(1, 2, 3)];
    result.paragraphs[1].boundingRegions = [region(1, 8, 9)];
    result.tables = [
      {
        rowCount: 1,
        columnCount: 1,
        spans: [{ offset: 500, length: 1 }],
        boundingRegions: [region(1, 1, 4)],
        cells: [{ rowIndex: 0, columnIndex: 0, content: "Free" }],
      },
    ];

    const { blocks } = normalizeLayout("a.pdf", result, "pdf");

    assert.deepEqual(
      blocks.map((block) => block.type),
      ["paragraph", "table"],
    );
  });

  it("keeps captions and repeats merged cells", () => {
    const result = layout([{ content: "Table 1: rates", page: 1 }]);
    const { spans } = result.paragraphs[0];
    result.tables = [
      {
        rowCount: 3,
        columnCount: 3,
        spans: [{ offset: 0, length: 100 }],
        caption: { content: "Table 1: rates", spans },
        cells: [
          ["Group", 0, 0, { rowSpan: 2, kind: "columnHeader" }],
          ["Rate", 0, 1, { columnSpan: 2, kind: "columnHeader" }],
          ["Low", 1, 1, { kind: "columnHeader" }],
          ["High", 1, 2, { kind: "columnHeader" }],
          ["a|b", 2, 0, {}],
          ["1", 2, 1, {}],
          ["2\n3", 2, 2, {}],
        ].map(([content, rowIndex, columnIndex, extra]) => ({
          content,
          rowIndex,
          columnIndex,
          ...(extra as object),
        })),
      },
    ];

    const { blocks } = normalizeLayout("a.pdf", result, "pdf");
    const table = blocks.find((block) => block.type === "table")!;

    assert.ok(table.type === "table");
    assert.equal(table.headerRowCount, 2);
    assert.equal(
      table.content,
      "| Group | Rate | Rate |\n| --- | --- | --- |\n" +
        "| Group | Low | High |\n| a\\|b | 1 | 2 3 |",
    );
    assert.ok(blocks.some((block) => block.content === "Table 1: rates"));
  });

  it("handles missing roles, empty text, page furniture and page breaks", () => {
    const result = layout([
      { content: "SHORT LINE", page: 1 },
      { content: "   ", page: 1 },
      { content: "Confidential", role: "pageHeader", page: 1 },
      { content: "1", role: "pageNumber", page: 1 },
      { content: "Starts on one page and ends on the next.", page: 1 },
    ]);
    result.paragraphs[4].boundingRegions.push(region(2, 0, 1));

    const { blocks } = normalizeLayout("a.pdf", result, "pdf");

    assert.deepEqual(
      blocks.map((block) => [block.type, block.pageStart, block.pageEnd]),
      [
        ["paragraph", 1, 1],
        ["paragraph", 1, 2],
      ],
    );
  });

  it("gives DOCX blocks no page numbers", () => {
    const { blocks } = normalizeLayout(
      "a.docx",
      layout([{ content: "Text", page: 1 }]),
      "docx",
    );

    assert.equal(blocks[0]!.pageStart, undefined);
  });

  it("takes the first row of an unmarked DOCX table as its header", () => {
    const table = () => ({
      ...layout([]),
      tables: [
        {
          rowCount: 2,
          columnCount: 1,
          spans: [{ offset: 0, length: 3 }],
          cells: [
            { rowIndex: 0, columnIndex: 0, content: "Plan" },
            { rowIndex: 1, columnIndex: 0, content: "Basic" },
          ],
        },
      ],
    });
    const content = (format: "pdf" | "docx") =>
      normalizeLayout("a", table(), format).blocks[0]!.content;

    assert.equal(content("docx"), "| Plan |\n| --- |\n| Basic |");
    assert.equal(content("pdf"), "|  |\n| --- |\n| Plan |\n| Basic |");
  });
});

describe("PDF page count", () => {
  it("counts PDF pages and refuses a damaged file", async () => {
    assert.equal(await countPdfPages(makePdf(3)), 3);
    await assert.rejects(
      countPdfPages(Buffer.from("%PDF-nonsense")),
      /could not be read/,
    );
  });
});

describe("Document Intelligence requests", () => {
  it("sends the file and asks for UTF-16 offsets", async () => {
    analysis.reset(layout([{ content: "Hello", page: 1 }]));
    const content = makePdf(1);

    const document = await extractDocument("a.pdf", content);

    assert.deepEqual(summary(document.blocks), [["paragraph", "Hello"]]);
    const [post] = analysis.requests;
    assert.match(post!.url, /prebuilt-layout:analyze/);
    assert.match(post!.url, /stringIndexType=utf16CodeUnit/);
    assert.equal(
      JSON.parse(post!.body as string).base64Source,
      content.toString("base64"),
    );
  });

  it("refuses an empty result", async () => {
    analysis.reset(layout([]));

    await assert.rejects(
      extractDocument("a.pdf", makePdf(1)),
      /contains no text/,
    );
  });

  it("refuses an invalid response", async () => {
    analysis.reset({ content: "x" });

    await assert.rejects(
      extractDocument("a.pdf", makePdf(1)),
      /invalid response/,
    );
  });
});
